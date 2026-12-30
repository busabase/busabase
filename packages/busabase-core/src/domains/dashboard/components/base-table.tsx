import { useVirtualizer } from "@tanstack/react-virtual";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type {
  BaseFieldVO,
  BaseVO,
  GalleryCardSize,
  GalleryCoverFit,
  GanttScale,
  RecordVO,
  ViewConfigVO,
  ViewGroupByVO,
  ViewType,
  ViewVO,
} from "busabase-contract/types";
import {
  flattenViewFilters,
  getGridRowHeight,
  isGridRowHeight,
  VIEW_FIELD_MIN_WIDTH,
} from "busabase-contract/types";
import { useReducedMotion } from "framer-motion";
import { Dialog, DialogTitle } from "kui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Skeleton } from "kui/skeleton";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
  Check,
  Columns3,
  ExternalLink,
  EyeOff,
  Filter,
  GanttChart,
  LayoutGrid,
  LoaderCircle,
  Maximize2,
  MoreHorizontal,
  MoveLeft,
  MoveRight,
  Paperclip,
  PenLine,
  PlaySquare,
  Plus,
  RotateCcw,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import {
  type ComponentProps,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { recordFindMessages } from "../../../i18n/record-find";
import {
  fieldColumnWidth,
  fieldDisplayKind,
  fieldLabel,
  fieldLinkPrefix,
  getMemberIds,
  isCoverFieldType,
  isFileFieldType,
} from "../../base/field-types";
import { getDateFieldOptions, parseDateFieldValue } from "../../base/utils/date-value";
import { resolveEmbedPreview } from "../../base/utils/embed";
import { getPrimaryField } from "../../base/utils/primary-field";
import { resolveStackByField } from "../../base/utils/view-field-resolution";
import { parseWhiteboardFieldValue } from "../../base/utils/whiteboard-value";
import { readCalendarMonth } from "../helpers/calendar-month-url";
import { getRecordTitle } from "../helpers/change-request";
import {
  getAttachmentRefs,
  getFieldChipEntries,
  getFieldPreviewText,
  getRelationRecordIds,
} from "../helpers/field";
import { fieldDesignHref } from "../helpers/field-visibility-navigation";
import {
  fieldValueToString,
  formatMemberChipLabel,
  isFormerMember,
  shortIdentifier,
} from "../helpers/format";
import { buildGridCellText, GRID_FIELD_PRESENTATION } from "../helpers/grid-cell-layout";
import { anchoredScrollTop } from "../helpers/group-scroll-anchor";
import { getInlineCellEditorKind } from "../helpers/inline-cell-edit";
import { mergeSearchIntoHref } from "../helpers/link-search";
import type { RecordCollectionStatus } from "../helpers/record-collection-status";
import { useRecordHref, useSourceViewSlug } from "../helpers/source-view-context";
import { withSourceView } from "../helpers/source-view-url";
import {
  buildTableCellPreview,
  TABLE_CELL_LINK_MAX_CHARS,
  TABLE_CELL_PREVIEW_MAX_CHARS,
} from "../helpers/table-cell-preview";
import { readTimelineState } from "../helpers/timeline-state-url";
import {
  canonicalizeViewFieldConfig,
  clampViewFieldWidth,
  getVisibleViewFieldSlugs,
  hideViewField,
  matchesViewField,
  moveViewField,
  resetViewFieldWidth,
  setViewFieldWidth,
} from "../helpers/view-config";
import { getViewConfigPatch, getViewUpdatePayload } from "../helpers/view-config-patch";
import { getGroupableFields, resolveViewGrouping } from "../helpers/view-grouping";
import { isOnlyRemainingView } from "../helpers/view-order";
import { buildSummaryAggregates, resolveViewFieldSummaries } from "../helpers/view-summaries";
import type {
  BaseTableViewState,
  RecordSubmitOptions,
  RecordsPagination,
  ViewFormPayload,
  ViewSubmitOptions,
  ViewUpdatePayload,
} from "../helpers/view-types";
import {
  gridCellKey,
  type UpdateRecordCell,
  useBaseGridEditing,
} from "../hooks/use-base-grid-editing";
import { type FieldFileUploader, useFieldFileUpload } from "../hooks/use-field-file-upload";
import type { GroupedGridGroup } from "../hooks/use-grouped-grid-data";
import type { RecordFindControl } from "../hooks/use-record-find";
import {
  getRecordFindHighlight,
  RecordFindHighlightProvider,
  useRecordFindHighlighter,
} from "../hooks/use-record-find-highlight";
import { getOmittedWhiteboardPreview, isListPayloadOmitted } from "../utils/list-payload-preview";
import { toSlugInput } from "../utils/slug-input";
import { useIsAnonymousVisitor } from "../visitor-context";
import { AppUserFieldValue } from "./app-user-field";
import { AttachmentValuePreview } from "./attachment-value-preview";
import { BusaBaseCalendar } from "./base-calendar";
import { BusaBaseGallery } from "./base-gallery";
import { BusaBaseGantt } from "./base-gantt";
import { BusaBaseKanban, type KanbanMoveRecord } from "./base-kanban";
import {
  type BaseGridEditingContextValue,
  InlineCellEditor,
  InlineCellStatusBadge,
  InlineEditableCellValue,
  InlineEditNotice,
  InlineMemberCellValue,
  useHasFinePointer,
  useInlineCellEditMessages,
} from "./base-table-inline-cell";
import { BaseViewTabs } from "./base-view-tabs";
import { BulkEditRecordsDialog } from "./bulk-edit-records-dialog";
import { DateFieldValue } from "./date-field";
import { FieldContextLink } from "./field-context-link";
import { FieldHelpPopover } from "./field-help";
import {
  FieldBadge,
  GridMultiselectBadge,
  LookupFieldValue,
  WhiteboardThumbnail,
} from "./field-preview";
import { FormulaValue } from "./formula-value";
import { GridCellCollection, GridCellText } from "./grid-cell-presentation";
import { GridGroupControl } from "./grid-group-control";
import {
  GRID_GROUP_FOOTER_HEIGHT,
  GRID_GROUP_HEADER_HEIGHT,
  GridGroupFooterRow,
  GridGroupHeaderRow,
  GroupedGridDataSource,
  gridGroupNeedsFooter,
  type ScopedGroupedGridData,
} from "./grid-group-rows";
import { GridHorizontalScrollbar } from "./grid-horizontal-scrollbar";
import { GridRowHeightControl } from "./grid-row-height-control";
import { GridSummaryFooter } from "./grid-summary-footer";
import { UserAvatar } from "./identity";
import { ImportRecordsDialog } from "./import-records-dialog";
import { DialogContent } from "./localized-dialog-content";
import { FORMER_MEMBER_CHIP_CLASS } from "./member-field";
import { NodeAgentPromptsDialog } from "./node-agent-prompts-dialog";
import { ConfirmActionDialog } from "./primitives";
import { RecordFind } from "./record-find-control";
import { RecordFindOutsideMatches, recordFindOutsideScope } from "./record-find-outside-matches";
import { RelationFieldAddButton } from "./relation-field";
import { SkillCellValue } from "./skill-cell";
import { SplitSubmitButton, useWorkspacePermissionLevel } from "./split-submit-button";
import {
  FIELD_TYPE_ICONS,
  ViewConfigEditorDialog,
  type ViewConfigEditorRequest,
  ViewConfigToolbar,
  ViewFieldsEditor,
} from "./view-config-editor";

// The primary column is frozen. On a phone a 260–340px frozen column covers the
// whole viewport, so every other field slides underneath it and can never be read.
// Capping it at 45vw leaves room to scroll the rest into view; on desktop 45vw is
// far wider than 340px, so the cap never applies there.
const FROZEN_COLUMN_CAP = "45vw";
const capFrozenColumn = (width: string) => `min(${width},${FROZEN_COLUMN_CAP})`;

const getRecordTableColumnWidth = (field: BaseFieldVO, index: number) => {
  if (index === 0) {
    return `minmax(${capFrozenColumn("260px")},${capFrozenColumn("340px")})`;
  }
  if (["body", "content", "description"].includes(field.slug)) {
    return "minmax(280px,420px)";
  }
  // "Fri, Oct 2, 2026, 11:00 AM GMT+1" plus a "-1" badge: the zone is the point
  // of a time-of-day value, so it must not be the part that gets truncated.
  if (field.type === "date" && getDateFieldOptions(field.options).includeTime) {
    return "minmax(270px,320px)";
  }
  return fieldColumnWidth(field.type);
};

// Keep the optional selection column and frozen primary field continuous while
// horizontally scrolling. Body cells carry no vertical dividers; the frozen
// primary column keeps a single hairline (no shadow) so scrolled-under cells
// still have an edge to slide beneath.
const baseTableStickyClassName =
  "sticky z-10 border-border/60 border-r bg-background transition-colors group-hover:bg-muted";

const baseTableHeaderStickyClassName = "sticky z-20 border-border/60 border-r bg-muted";

/** Sticky class for the leading bulk-select checkbox cell (per row). Pairs with `baseTableStickyClassName` above — see its comment. */
const baseTableSelectionStickyCellClassName =
  "sticky left-0 z-10 bg-background transition-colors group-hover:bg-muted";
/** Sticky class for the leading bulk-select "select all" checkbox header. Pairs with `baseTableHeaderStickyClassName` above. */
const baseTableSelectionStickyHeaderClassName = "sticky left-0 z-20 border-border/50 bg-muted";

function leadingColumnsOffset(hasSelectionColumn: boolean) {
  return hasSelectionColumn ? "left-9" : "left-0";
}

// The right-hand sticky "record status" column is disabled for live rows: every
// record rendered there is `status: "active"` (archived ones render in their own
// block further down), so the column was a constant pill costing 112px of
// horizontal room on every base. Archived rows keep this trailing cell — it
// carries the "Archived" pill *and* the Restore button — so the cell class stays
// while the column header is commented out below.
const baseTableStatusCellClassName =
  "flex min-w-0 items-center overflow-hidden border-border/70 border-l bg-background px-2 md:sticky md:right-0 md:z-10 group-hover:bg-muted";

// const baseTableStatusHeaderClassName =
//   "flex items-center border-border/70 border-l bg-muted px-2 font-medium md:sticky md:right-0 md:z-30";

function FieldColumnHeader({
  actionsDisabled,
  layoutEditable,
  activeView,
  allFields,
  baseName,
  baseNodeId,
  baseSlug,
  busy,
  field,
  isPrimary,
  canMoveLeft,
  canMoveRight,
  customWidth,
  dragOver,
  dragging,
  highlighted,
  name,
  onDragEnd,
  onDragLeave,
  onDragOver,
  onDragStart,
  onDrop,
  onMove,
  onOpenViewEditor,
  onQuickUpdate,
  onResizeCancel,
  onResizeCommit,
  onResizePreview,
  hasSelectionColumn,
  sticky,
}: {
  actionsDisabled: boolean;
  /**
   * Whether this viewer may propose changes to the view's layout (order,
   * width, visibility). Without changeRequest access the server refuses them,
   * so the controls are off; the menu still opens for what only reads.
   */
  layoutEditable: boolean;
  activeView: ViewVO | null;
  allFields: BaseFieldVO[];
  /** Node identity of the Base this column belongs to — the Agent prompts
   *  dialog names the node so the agent can locate the column. */
  baseName: string;
  baseNodeId: string;
  baseSlug: string;
  busy: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  customWidth?: number;
  dragOver: boolean;
  dragging: boolean;
  highlighted?: boolean;
  field: BaseFieldVO;
  isPrimary: boolean;
  name: string;
  onDragEnd: () => void;
  onDragLeave: () => void;
  onDragOver: (placement: "before" | "after") => void;
  onDragStart: () => void;
  onDrop: (sourceSlug: string, placement: "before" | "after") => void;
  onMove: (direction: "left" | "right") => void;
  onOpenViewEditor: (section: "filters" | "sorts", fieldId: string) => void;
  onQuickUpdate: (config: ViewConfigVO) => Promise<boolean>;
  onResizeCancel: () => void;
  onResizeCommit: (width: number) => void;
  onResizePreview: (width: number) => void;
  hasSelectionColumn: boolean;
  sticky: boolean;
}) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  const Icon = FIELD_TYPE_ICONS[field.type];
  const metadata = `${name} - ${fieldLabel(field.type)} (${field.slug})`;
  const activeSort = activeView?.config.sorts.find((sort) => matchesViewField(sort, field));
  const activeFilter = (activeView ? flattenViewFilters(activeView.config.filters) : []).find(
    (filter) => matchesViewField(filter, field),
  );
  const [open, setOpen] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const isAnonVisitor = useIsAnonymousVisitor();
  const visibleFieldCount = activeView
    ? getVisibleViewFieldSlugs(activeView.config, allFields).length
    : allFields.length;
  const resizeSession = useRef<{ startWidth: number; startX: number; width: number } | null>(null);
  const layoutLocked = actionsDisabled || !layoutEditable;

  const getDropPlacement = (event: DragEvent<HTMLDivElement>): "before" | "after" => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left + rect.width / 2 ? "before" : "after";
  };

  const startResize = (event: PointerEvent<HTMLButtonElement>) => {
    if (!activeView || layoutLocked) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const header = event.currentTarget.parentElement;
    const startWidth = customWidth ?? header?.getBoundingClientRect().width ?? VIEW_FIELD_MIN_WIDTH;
    resizeSession.current = { startWidth, startX: event.clientX, width: startWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const previewResize = (event: PointerEvent<HTMLButtonElement>) => {
    if (!resizeSession.current) {
      return;
    }
    const width = clampViewFieldWidth(
      resizeSession.current.startWidth + event.clientX - resizeSession.current.startX,
    );
    resizeSession.current.width = width;
    onResizePreview(width);
  };

  const finishResize = (event: PointerEvent<HTMLButtonElement>) => {
    const session = resizeSession.current;
    if (!session) {
      return;
    }
    resizeSession.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    if (Math.round(session.startWidth) === session.width) {
      onResizeCancel();
      return;
    }
    onResizeCommit(session.width);
  };

  const resizeWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!activeView || layoutLocked || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) {
      return;
    }
    event.preventDefault();
    const current = customWidth ?? event.currentTarget.parentElement?.getBoundingClientRect().width;
    if (current === undefined) {
      return;
    }
    const step = event.shiftKey ? 32 : 16;
    const width = clampViewFieldWidth(current + (event.key === "ArrowRight" ? step : -step));
    onResizePreview(width);
    onResizeCommit(width);
  };

  const runUpdate = async (config: ViewConfigVO) => {
    if (await onQuickUpdate(config)) {
      setOpen(false);
    }
  };

  return (
    <div
      aria-label={metadata}
      aria-sort={
        activeSort?.direction === "asc"
          ? "ascending"
          : activeSort?.direction === "desc"
            ? "descending"
            : undefined
      }
      className={`group/header relative flex h-full min-w-0 items-center gap-1 border-border/40 border-r px-1.5 font-medium ${
        sticky
          ? `${baseTableHeaderStickyClassName} ${leadingColumnsOffset(hasSelectionColumn)}`
          : ""
      } ${dragOver || highlighted ? "ring-2 ring-inset ring-primary/60" : ""} ${dragging ? "opacity-55" : ""}`}
      data-field-slug={field.slug}
      data-new-field={highlighted ? "true" : undefined}
      data-field-width={customWidth}
      data-reorder-target={dragOver ? "true" : undefined}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onDragLeave();
        }
      }}
      onDragOver={(event) => {
        if (!activeView || layoutLocked || dragging) {
          return;
        }
        event.preventDefault();
        onDragOver(getDropPlacement(event));
      }}
      onDrop={(event) => {
        if (!activeView || layoutLocked || dragging) {
          return;
        }
        event.preventDefault();
        onDrop(event.dataTransfer.getData("text/plain"), getDropPlacement(event));
      }}
      role="columnheader"
      tabIndex={-1}
      title={metadata}
    >
      {activeView && !isPrimary ? (
        <button
          aria-label={fmt(messages.base.dragFieldAria, { name })}
          className="hidden size-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/60 hover:bg-accent hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-35 md:inline-flex"
          data-testid={`field-drag-handle-${field.slug}`}
          disabled={layoutLocked}
          draggable={!layoutLocked}
          onDragEnd={onDragEnd}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", field.slug);
            onDragStart();
          }}
          title={fmt(messages.base.dragFieldAria, { name })}
          type="button"
        >
          <Icon
            aria-hidden="true"
            className="size-3.5 text-muted-foreground/80"
            data-field-type-icon={field.type}
          />
        </button>
      ) : (
        <Icon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground/80"
          data-field-type-icon={field.type}
        />
      )}
      <span className="truncate">{name}</span>
      <FieldHelpPopover help={field.options.help} name={name} fieldId={field.id} />
      <span className="relative ml-auto size-7 shrink-0">
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger asChild>
            <button
              aria-label={fmt(messages.base.fieldActionsAria, { name })}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              data-testid={`field-header-actions-${field.slug}`}
              disabled={actionsDisabled}
              title={fmt(messages.base.fieldActionsAria, { name })}
              type="button"
            >
              {busy ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <MoreHorizontal className="size-3.5" />
              )}
            </button>
          </PopoverTrigger>
          {activeFilter ? (
            <Filter
              aria-label={messages.base.fieldFilterActive}
              className="pointer-events-none absolute -left-0.5 top-0 size-3 text-primary"
              data-field-filter-active
            />
          ) : null}
          {activeSort?.direction === "asc" ? (
            <ArrowUp
              aria-hidden="true"
              className="pointer-events-none absolute -left-0.5 bottom-0 size-3 text-foreground"
            />
          ) : activeSort?.direction === "desc" ? (
            <ArrowDown
              aria-hidden="true"
              className="pointer-events-none absolute -left-0.5 bottom-0 size-3 text-foreground"
            />
          ) : null}
          <PopoverContent align="end" className="w-72 p-0" sideOffset={4}>
            {!activeView ? (
              <div className="p-3">
                <p className="text-muted-foreground text-xs leading-5">
                  {messages.base.savedViewRequired}
                </p>
                <FieldContextLink
                  className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-foreground px-3 font-medium text-background text-xs transition-colors hover:bg-foreground/85"
                  data-testid={`header-edit-field-${field.slug}`}
                  href={fieldDesignHref(baseSlug, currentSearch)}
                  onClick={() => setOpen(false)}
                >
                  <PenLine className="size-3.5" />
                  {messages.base.editField}
                </FieldContextLink>
              </div>
            ) : (
              <div className="divide-y divide-border/60 text-xs">
                <div className="p-2">
                  <div className="mb-1 px-2 font-medium text-muted-foreground">
                    {messages.base.moveField}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      aria-label={messages.base.moveFieldLeft}
                      className="flex h-8 items-center justify-center gap-1.5 rounded transition-colors hover:bg-accent disabled:opacity-40"
                      disabled={layoutLocked || !canMoveLeft}
                      onClick={() => {
                        onMove("left");
                        setOpen(false);
                      }}
                      type="button"
                    >
                      <MoveLeft className="size-3.5" />
                      {messages.base.moveFieldLeft}
                    </button>
                    <button
                      aria-label={messages.base.moveFieldRight}
                      className="flex h-8 items-center justify-center gap-1.5 rounded transition-colors hover:bg-accent disabled:opacity-40"
                      disabled={layoutLocked || !canMoveRight}
                      onClick={() => {
                        onMove("right");
                        setOpen(false);
                      }}
                      type="button"
                    >
                      {messages.base.moveFieldRight}
                      <MoveRight className="size-3.5" />
                    </button>
                  </div>
                  <button
                    className="mt-1 flex h-8 w-full items-center gap-2 rounded px-2 text-left transition-colors hover:bg-accent disabled:opacity-40"
                    disabled={
                      layoutLocked || activeView.config.fieldWidths?.[field.slug] === undefined
                    }
                    onClick={() => runUpdate(resetViewFieldWidth(activeView.config, field.slug))}
                    type="button"
                  >
                    <RotateCcw className="size-3.5" />
                    {messages.base.resetFieldWidth}
                  </button>
                </div>
                <div className="p-2">
                  <button
                    className="flex h-8 w-full items-center gap-2 rounded px-2 text-left transition-colors hover:bg-accent"
                    data-testid={`header-view-filter-${field.slug}`}
                    onClick={() => {
                      setOpen(false);
                      onOpenViewEditor("filters", field.id);
                    }}
                    type="button"
                  >
                    <Filter className="size-3.5" />
                    {messages.base.editFieldFilter}
                  </button>
                  <button
                    className="flex h-8 w-full items-center gap-2 rounded px-2 text-left transition-colors hover:bg-accent"
                    data-testid={`header-view-sort-${field.slug}`}
                    onClick={() => {
                      setOpen(false);
                      onOpenViewEditor("sorts", field.id);
                    }}
                    type="button"
                  >
                    <ArrowUpDown className="size-3.5" />
                    {messages.base.editFieldSort}
                  </button>
                </div>

                <div className="p-2">
                  {!isPrimary ? (
                    <button
                      className="flex h-8 w-full items-center gap-2 rounded px-2 text-left transition-colors hover:bg-accent disabled:opacity-50"
                      disabled={layoutLocked || visibleFieldCount <= 1}
                      onClick={() => runUpdate(hideViewField(activeView.config, field, allFields))}
                      title={visibleFieldCount <= 1 ? messages.base.cannotHideLastField : undefined}
                      type="button"
                    >
                      <EyeOff className="size-3.5" />
                      {messages.base.hideField}
                    </button>
                  ) : null}
                  <FieldContextLink
                    className="flex h-8 w-full items-center gap-2 rounded px-2 transition-colors hover:bg-accent"
                    data-testid={`header-edit-field-${field.slug}`}
                    href={fieldDesignHref(baseSlug, currentSearch, activeView.id)}
                    onClick={() => setOpen(false)}
                  >
                    <PenLine className="size-3.5" />
                    {messages.base.editField}
                  </FieldContextLink>
                </div>
              </div>
            )}
            {/* Outside the activeView branch on purpose: asking an agent to work
                on this column doesn't depend on a saved view existing, so it is
                the one item that is present in both states of this popover. */}
            {isAnonVisitor ? null : (
              <div className="border-border/60 border-t p-2 text-xs">
                <button
                  className="flex h-8 w-full items-center gap-2 rounded px-2 text-left transition-colors hover:bg-accent"
                  data-testid={`field-agent-prompts-${field.slug}`}
                  onClick={() => {
                    setOpen(false);
                    setPromptsOpen(true);
                  }}
                  type="button"
                >
                  <Sparkles className="size-3.5" />
                  {messages.agentPrompts.title}
                </button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      </span>
      {promptsOpen && (
        // `orpc={null}` — a field-scoped dialog never reads custom scenario
        // prompts (node-agent-prompts-v2.md §7.3 only replaces the whole-node
        // scenario tier; see `buildNodeAgentPrompts`'s `scope.kind` check), so
        // it must not spend a request fetching them.
        <NodeAgentPromptsDialog
          orpc={null}
          nodeId={baseNodeId}
          nodeName={baseName}
          nodeType="base"
          onOpenChange={setPromptsOpen}
          open={promptsOpen}
          scope={{
            fieldName: name,
            fieldSlug: field.slug,
            fieldType: field.type,
            kind: "field",
          }}
        />
      )}
      {activeView ? (
        <button
          aria-keyshortcuts="ArrowLeft ArrowRight"
          aria-label={fmt(messages.base.resizeFieldAria, { name })}
          className="absolute inset-y-0 right-0 z-30 hidden w-2 translate-x-1/2 cursor-col-resize touch-none items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30 md:flex"
          data-testid={`field-resize-handle-${field.slug}`}
          disabled={layoutLocked}
          onKeyDown={resizeWithKeyboard}
          onPointerCancel={() => {
            resizeSession.current = null;
            onResizeCancel();
          }}
          onPointerDown={startResize}
          onPointerMove={previewResize}
          onPointerUp={finishResize}
          title={fmt(messages.base.resizeFieldAria, { name })}
          type="button"
        >
          <span className="h-4 w-px bg-border transition-colors group-hover/header:bg-foreground/40" />
        </button>
      ) : null}
    </div>
  );
}

export { applyViewConfigToRecords } from "../../base/utils/view-records";

const toSlug = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// A full 100-record page is windowed; smaller pages render plainly.
const VIRTUALIZE_ROW_THRESHOLD = 100;

/**
 * What the table body renders, in order. An ungrouped grid is only record
 * rows; a grouped one interleaves each group's header and footer rows, and
 * every record still goes through the one `BusaBaseRecordRow` renderer.
 */
type GridBodyItem =
  | { kind: "record"; key: string; record: RecordVO }
  | { kind: "group"; key: string; group: GroupedGridGroup }
  | { kind: "group-footer"; key: string; group: GroupedGridGroup };

const NO_RECORDS: RecordVO[] = [];

// One canonical record row, shared by the plain and virtualized render paths.
// `style` carries the absolute-positioning transform when virtualized.
function BusaBaseRecordRow({
  client,
  record,
  fields,
  columnTemplate,
  baseSlug,
  grid,
  relationRecords,
  rowIndex,
  rowHeight,
  style,
  selectable,
  selected,
  onToggleSelected,
  onOpenRecord,
  onUploadAttachment,
}: {
  client: BusabaseDashboardApiClient;
  record: RecordVO;
  /** In-cell editing controller; null keeps every cell read-only. */
  grid: BaseGridEditingContextValue | null;
  fields: BaseFieldVO[];
  columnTemplate: string;
  baseSlug?: string;
  relationRecords: RecordVO[];
  rowIndex: number;
  rowHeight: number;
  style?: CSSProperties;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelected?: (record: RecordVO) => void;
  onOpenRecord?: (record: RecordVO) => void;
  onUploadAttachment?: FieldFileUploader;
}) {
  const messages = useCoreI18n();
  const currentRecordHref = useRecordHref(`/base/${baseSlug ?? record.base.slug}/${record.id}`);
  return (
    <div
      aria-rowindex={rowIndex}
      className="group grid items-stretch border-border/60 border-b text-sm transition-colors hover:bg-muted/35"
      data-record-id={record.id}
      role="row"
      style={{ gridTemplateColumns: columnTemplate, height: rowHeight, ...style }}
      tabIndex={-1}
    >
      {selectable ? (
        <div
          className={`flex items-center justify-center ${baseTableSelectionStickyCellClassName}`}
          role="gridcell"
          tabIndex={-1}
        >
          <input
            aria-label={messages.base.selectRecord}
            checked={Boolean(selected)}
            className="size-3.5 cursor-pointer accent-foreground"
            data-testid="base-record-select"
            onChange={() => onToggleSelected?.(record)}
            type="checkbox"
          />
        </div>
      ) : null}
      {fields.map((field, index) => (
        <RecordTableCell
          client={client}
          currentRecordHref={currentRecordHref}
          field={field}
          grid={grid}
          hasSelectionColumn={Boolean(selectable)}
          index={index}
          key={field.id}
          onOpenRecord={onOpenRecord}
          onUploadAttachment={onUploadAttachment}
          record={record}
          records={relationRecords}
          rowHeight={rowHeight}
        />
      ))}
      {/* Record-status cell disabled — see baseTableStatusCellClassName above.
      <div className={baseTableStatusCellClassName} role="gridcell" tabIndex={-1}>
        <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-md bg-muted/55 px-2 py-0.5 text-muted-foreground text-xs capitalize">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-55" />
          <span className="truncate">{record.status}</span>
        </span>
      </div>
      */}
    </div>
  );
}

// Stable ids + cycling widths for the loading-rows skeleton below, following the
// same static-array convention as skeletons.tsx (deterministic, no index keys).
const SKELETON_ROWS = [
  "skel-row-1",
  "skel-row-2",
  "skel-row-3",
  "skel-row-4",
  "skel-row-5",
  "skel-row-6",
];
const SKELETON_CELL_WIDTHS = ["80%", "60%", "72%", "55%", "66%"];

// Body-only loading placeholder shown while the active base's first page of
// records is still in flight. Mirrors the real rows' column template so the
// table doesn't jump when data arrives, and — unlike the page-level
// BaseTableSkeleton — leaves the already-loaded header/view-tabs/toolbar above
// it alone instead of replacing them with a fake shimmer.
function BusaBaseTableRowsSkeleton({
  columnTemplate,
  hasSelectionColumn,
  rowHeight,
}: {
  columnTemplate: string;
  hasSelectionColumn: boolean;
  rowHeight: number;
}) {
  const stickyFieldColumnIndex = Number(hasSelectionColumn);
  return (
    <div aria-hidden>
      {SKELETON_ROWS.map((rowId, rowIndex) => (
        <div
          className="grid items-center overflow-hidden border-border/60 border-b"
          key={rowId}
          style={{ gridTemplateColumns: columnTemplate, height: rowHeight }}
        >
          {columnTemplate.split(" ").map((column, columnIndex) => (
            <div
              className={
                hasSelectionColumn && columnIndex === 0
                  ? baseTableSelectionStickyCellClassName
                  : columnIndex === stickyFieldColumnIndex
                    ? `${baseTableStickyClassName} ${leadingColumnsOffset(hasSelectionColumn)}`
                    : "flex h-full items-center"
              }
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed-order grid cells, no stable id
              key={`${rowId}-${column}-${columnIndex}`}
            >
              {hasSelectionColumn && columnIndex === 0 ? null : (
                <Skeleton
                  className="mx-2 h-4"
                  style={{
                    width:
                      SKELETON_CELL_WIDTHS[(rowIndex + columnIndex) % SKELETON_CELL_WIDTHS.length],
                  }}
                />
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * While a find is committed, cells in the fields it searched (the server's
 * scope: the chosen field, or the eligible fields the View shows) mark the
 * query, so every kept row shows why it matched.
 */
export function BusaBaseTable(props: ComponentProps<typeof BusaBaseTableContent>) {
  const { activeView, base, recordFind, records } = props;
  const fields = base?.fields ?? records[0]?.base.fields;
  const findHighlight = useMemo(
    () => getRecordFindHighlight(recordFind?.input, fields ?? [], activeView?.config),
    [recordFind?.input, fields, activeView?.config],
  );
  return (
    <RecordFindHighlightProvider value={findHighlight}>
      <BusaBaseTableContent {...props} />
    </RecordFindHighlightProvider>
  );
}

function BusaBaseTableContent({
  activeView,
  viewState,
  client,
  archivedViews = [],
  archivedRecords = [],
  archivedPagination,
  base,
  onCreateView,
  onDeleteView,
  onDeleteRecords,
  onImportRecords,
  onUpdateRecords,
  onRestoreView,
  onRestoreRecord,
  onMoveRecord,
  onOpenRecord,
  onPatchRecord,
  onReorderView,
  onUpdateRecordCell,
  onUploadAttachment,
  onUpdateView,
  onLocalGroupingChange,
  records,
  relationRecords = records,
  pagination,
  recordFind,
  scrollElementRef,
  views,
}: {
  client: BusabaseDashboardApiClient;
  activeView: ViewVO | null;
  viewState?: BaseTableViewState;
  archivedViews?: ViewVO[];
  archivedRecords?: RecordVO[];
  archivedPagination?: { hasMore: boolean; isLoadingMore: boolean; loadMore: () => void };
  base: BaseVO | null;
  onCreateView: (
    base: BaseVO,
    payload: ViewFormPayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  onDeleteView: (view: ViewVO) => Promise<void>;
  /**
   * Bulk delete for the multi-select toolbar. Creates one delete Change
   * Request per selected record (there is no batch-delete backend endpoint),
   * optionally auto-approving and merging each one. Resolves with an
   * ok/failed tally rather than throwing so a partial failure can still be
   * summarized instead of silently reported as a full success.
   */
  onDeleteRecords?: (
    records: RecordVO[],
    options?: RecordSubmitOptions,
  ) => Promise<{ ok: number; failed: number }>;
  /**
   * Patch every selected record in ONE atomic change request. Unlike
   * `onDeleteRecords` (which loops single-record calls because no batch delete
   * endpoint exists) this is a single call that either lands entirely or not at
   * all, so it throws rather than returning a partial tally.
   */
  onUpdateRecords?: (
    base: BaseVO,
    records: RecordVO[],
    fields: Record<string, unknown>,
    options?: RecordSubmitOptions,
  ) => Promise<void>;
  /** Create N records from pasted rows, as one change request. */
  onImportRecords?: (
    base: BaseVO,
    rows: Array<Record<string, unknown>>,
    options?: RecordSubmitOptions,
  ) => Promise<void>;
  onRestoreView?: (view: ViewVO) => Promise<void>;
  onRestoreRecord?: (record: RecordVO) => Promise<void>;
  /** Kanban drag-to-move: set one field on a record and auto-merge, no navigation. */
  onMoveRecord?: KanbanMoveRecord;
  onOpenRecord?: (record: RecordVO) => void;
  /** Gantt drag-to-reschedule: patch several fields at once and auto-merge, no navigation. */
  onPatchRecord?: (
    record: RecordVO,
    patch: Record<string, unknown>,
  ) => Promise<{ materialized: true } | { materialized: false; changeRequestId: string }>;
  /** Drag-to-reorder a view tab; `position` is its 0-based target index among the Base's views. */
  onReorderView?: (view: ViewVO, position: number) => void;
  /**
   * In-cell editing: save ONE field of one record through the record edit
   * form's write path (a change request that merges when the viewer may write,
   * and stays pending when they may only propose). Without it the grid stays
   * read-only, exactly as before.
   */
  onUpdateRecordCell?: UpdateRecordCell;
  /** Uploads attachment field files before their refs are committed to the record. */
  onUploadAttachment?: FieldFileUploader;
  onUpdateView: (
    view: ViewVO,
    payload: ViewUpdatePayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  onLocalGroupingChange?: (groupBy: ViewGroupByVO[]) => void;
  records: RecordVO[];
  relationRecords?: RecordVO[];
  pagination?: RecordsPagination;
  recordFind?: RecordFindControl;
  scrollElementRef: RefObject<HTMLElement | null>;
  views: ViewVO[];
}) {
  const messages = useCoreI18n();
  const currentSearch = useSearch();
  const sourceViewSlug = useSourceViewSlug();
  const resolveIString = useIString();
  const locale = useCoreLocale();
  const findMessages = recordFindMessages[locale];
  const kanbanStackField =
    activeView?.type === "kanban"
      ? resolveStackByField(base, base?.fields ?? [], activeView.config.stackByFieldSlug)
      : null;
  const collectionQueryScope = JSON.stringify([
    base?.id,
    activeView?.id,
    activeView?.config.filters,
    activeView?.config.sorts,
    kanbanStackField?.slug,
    kanbanStackField?.options.choices?.map((choice) => choice.id),
    activeView?.type === "calendar"
      ? [
          activeView.config.dateFieldSlug,
          readCalendarMonth(currentSearch, `${base?.id ?? ""}:${activeView.id}`),
        ]
      : null,
    activeView?.type === "gantt"
      ? [
          activeView.config.startFieldSlug,
          activeView.config.endFieldSlug,
          activeView.config.ganttScale,
          readTimelineState(currentSearch, `${base?.id ?? ""}:${activeView.id}`),
        ]
      : null,
    recordFind?.input,
  ]);
  const viewLoadsRecords =
    activeView?.type === "kanban" ||
    activeView?.type === "calendar" ||
    activeView?.type === "gantt";
  const [collectionStatus, setCollectionStatus] = useState<RecordCollectionStatus>();
  const currentCollectionStatus =
    collectionStatus?.scope === collectionQueryScope ? collectionStatus : undefined;
  const recordFindControl = recordFind
    ? {
        ...recordFind,
        isFetching: viewLoadsRecords
          ? (currentCollectionStatus?.isFetching ?? true)
          : recordFind.isFetching,
      }
    : undefined;
  // An empty find in this view also looks across the whole Base (table and gallery here).
  const findOutside = recordFindOutsideScope(client, base, activeView);
  const recordsPending = Boolean(
    pagination?.isLoading ||
      recordFind?.isPending ||
      (recordFind?.hasQuery &&
        (viewLoadsRecords ? recordFindControl?.isFetching : pagination?.isFetching)),
  );
  const [location, navigate] = useLocation();
  const reduceMotion = useReducedMotion();
  const [highlightedFieldSlug, setHighlightedFieldSlug] = useState<string | null>(null);
  const [editingViewMode, setEditingViewMode] = useState<"create" | "edit" | null>(null);
  const [isDeletingView, setIsDeletingView] = useState(false);
  const [confirmDeleteView, setConfirmDeleteView] = useState<ViewVO | null>(null);
  const [viewActionError, setViewActionError] = useState<string | null>(null);
  const [showArchivedRecords, setShowArchivedRecords] = useState(false);
  const [restoringViewId, setRestoringViewId] = useState<string | null>(null);
  const [showArchivedViews, setShowArchivedViews] = useState(false);
  const [restoringRecordId, setRestoringRecordId] = useState<string | null>(null);
  const [quickUpdatingFieldId, setQuickUpdatingFieldId] = useState<string | null>(null);
  const [viewEditorRequest, setViewEditorRequest] = useState<ViewConfigEditorRequest | null>(null);
  const [columnWidthDrafts, setColumnWidthDrafts] = useState<Record<string, number>>({});
  const [draggingFieldSlug, setDraggingFieldSlug] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    placement: "before" | "after";
    slug: string;
  } | null>(null);
  const [selectedRecordIds, setSelectedRecordIds] = useState<Set<string>>(
    () => new Set(viewState?.selectedRecordIds ?? []),
  );
  const [isBulkDeleting, setIsBulkDeleting] = useState<"immediate" | "changeRequest" | null>(null);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  // A public read-only visitor gets no "New record" affordance — the create
  // route/mutation isn't on the anonymous allowlist, so it could only ever fail.
  const isAnon = useIsAnonymousVisitor();
  // The viewer's level on THIS Base: BaseDetailView provides the server's
  // effective node level (`bases.get` → `viewerPermissionLevel`), falling back
  // to the workspace level. A `read` grant may look but never propose.
  const basePermissionLevel = useWorkspacePermissionLevel();
  const canPropose = !isAnon && hasApiKeyLevel(basePermissionLevel, "changeRequest");
  // The view order is shared by everyone on the Base, so only someone who can
  // write may drag the tabs (a proposer would only queue a review per drop).
  const canReorderViews =
    !isAnon && Boolean(onReorderView) && hasApiKeyLevel(basePermissionLevel, "write");
  // A Base must keep at least one view; the server refuses to delete the last.
  const activeViewIsLastView = activeView ? isOnlyRemainingView(views, activeView) : false;
  const lastViewDeleteHintId = useId();
  const allFields = base?.fields ?? records[0]?.base.fields ?? [];
  const rowHeight = getGridRowHeight(activeView?.config.rowHeight);
  const primaryField = getPrimaryField({ fields: allFields });
  const fields = activeView
    ? getVisibleViewFieldSlugs(activeView.config, allFields)
        .map((slug) => allFields.find((field) => field.slug === slug))
        .filter((field): field is BaseFieldVO => Boolean(field))
    : allFields;
  const fieldColumns = fields.map((field, index) => {
    const width = columnWidthDrafts[field.slug] ?? activeView?.config.fieldWidths?.[field.slug];
    if (width === undefined) return getRecordTableColumnWidth(field, index);
    return index === 0 ? capFrozenColumn(`${width}px`) : `${width}px`;
  });
  // Multi-select + bulk delete only make sense where there's a delete handler
  // wired in and the visitor can actually write (an anonymous read-only
  // visitor would only ever see the checkboxes fail).
  const selectionEnabled = Boolean(onDeleteRecords) && canPropose;
  const columnTemplate = [...(selectionEnabled ? ["36px"] : []), ...fieldColumns].join(" ");
  // Archived rows still need the trailing 112px track that the record-status
  // column used to provide — it holds their "Archived" pill and Restore button.
  const archivedColumnTemplate = `${columnTemplate} 112px`;
  // Table-only presentation saved in the view: footer summaries, and grouping.
  // A grouping whose field is gone or changed type renders the plain grid.
  const isTableView = Boolean(activeView && activeView.type === "table");
  const grouping = isTableView && base ? resolveViewGrouping(activeView, allFields) : null;
  const fieldSummaries = isTableView
    ? resolveViewFieldSummaries(activeView?.config, allFields)
    : new Map<string, never>();
  const summaryAggregates = buildSummaryAggregates(fieldSummaries.values());
  const groupedScope =
    grouping && base && activeView
      ? JSON.stringify([base.id, activeView.id, grouping.field.id])
      : null;
  const [groupedState, setGroupedState] = useState<ScopedGroupedGridData | null>(null);
  const groupedData = groupedScope && groupedState?.scope === groupedScope ? groupedState : null;
  // Leaving grouped mode drops the last grouped result, so regrouping the same
  // view never flashes it before the fresh queries report.
  useEffect(() => {
    if (!groupedScope) setGroupedState(null);
  }, [groupedScope]);
  const isGrouped = grouping !== null;
  // The rows on screen: the loaded page, or every expanded group's loaded rows.
  const tableRecords = grouping ? (groupedData?.records ?? NO_RECORDS) : records;
  const tablePending = grouping
    ? Boolean(recordFind?.isPending || !groupedData || groupedData.status === "pending")
    : recordsPending;
  // The footer row: values for whoever can see them, menus for whoever can
  // change the view. A view without summaries shows it only to the latter.
  const showSummaryFooter = Boolean(isTableView && base && (fieldSummaries.size > 0 || canPropose));
  // The find box spins while whatever the table is showing refetches.
  const tableRecordFindControl =
    grouping && recordFindControl
      ? { ...recordFindControl, isFetching: groupedData?.isFetching ?? true }
      : recordFindControl;
  const tableRelationRecords = useMemo(
    () =>
      groupedData?.relationRecords.length
        ? [...relationRecords, ...groupedData.relationRecords]
        : relationRecords,
    [groupedData?.relationRecords, relationRecords],
  );
  const bodyItems = useMemo<GridBodyItem[]>(() => {
    if (!isGrouped) {
      return tableRecords.map((record) => ({ kind: "record", key: record.id, record }));
    }
    return (groupedData?.groups ?? []).flatMap((group): GridBodyItem[] => [
      { kind: "group", key: `group:${group.id}`, group },
      ...(group.collapsed
        ? []
        : group.records.map(
            (record): GridBodyItem => ({ kind: "record", key: record.id, record }),
          )),
      ...(gridGroupNeedsFooter(group)
        ? [{ kind: "group-footer" as const, key: `group-footer:${group.id}`, group }]
        : []),
    ]);
  }, [isGrouped, groupedData?.groups, tableRecords]);
  const selectedRecords = tableRecords.filter((record) => selectedRecordIds.has(record.id));
  const allRecordsSelected =
    selectionEnabled && tableRecords.length > 0 && selectedRecords.length === tableRecords.length;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a merged View revision invalidates transient drag/resize state.
  useEffect(() => {
    setColumnWidthDrafts({});
    setDraggingFieldSlug(null);
    setDropTarget(null);
  }, [activeView?.id, activeView?.updatedAt]);

  // Switching base/view invalidates the current selection entirely; within
  // the same base, prune ids for records no longer in the loaded page (e.g.
  // after a merge/refresh) instead of blowing away the whole selection.
  const selectionQuery = recordFind?.query.trim() ?? "";
  const selectionScope = `${base?.id ?? ""}:${activeView?.id ?? ""}:${selectionQuery}:${selectionQuery ? (recordFind?.fieldId ?? "") : ""}`;
  const previousSelectionScope = useRef(selectionScope);
  useEffect(() => {
    if (previousSelectionScope.current !== selectionScope) {
      previousSelectionScope.current = selectionScope;
      setSelectedRecordIds(new Set());
      setBulkDeleteError(null);
    }
  }, [selectionScope]);

  useEffect(() => {
    if (viewState) viewState.selectedRecordIds = [...selectedRecordIds];
  }, [viewState, selectedRecordIds]);

  const selectionSourcePending = grouping ? tablePending : Boolean(pagination?.isLoading);
  useEffect(() => {
    // A returning page may still be loading. Prune against the actual loaded
    // result, not its temporary empty skeleton, so deleted rows never revive.
    if (selectionSourcePending) return;
    setSelectedRecordIds((current) => {
      if (current.size === 0) return current;
      const recordIds = new Set(tableRecords.map((record) => record.id));
      const next = new Set([...current].filter((id) => recordIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [tableRecords, selectionSourcePending]);

  const toggleRecordSelected = (record: RecordVO) => {
    setSelectedRecordIds((current) => {
      const next = new Set(current);
      if (next.has(record.id)) {
        next.delete(record.id);
      } else {
        next.add(record.id);
      }
      return next;
    });
  };

  const toggleSelectAllRecords = () => {
    setSelectedRecordIds(allRecordsSelected ? new Set() : new Set(tableRecords.map((r) => r.id)));
  };

  const runBulkDelete = async (mergeImmediately: boolean) => {
    if (!onDeleteRecords || selectedRecords.length === 0) return;
    setBulkDeleteError(null);
    setIsBulkDeleting(mergeImmediately ? "immediate" : "changeRequest");
    try {
      await onDeleteRecords(selectedRecords, { mergeImmediately });
      setSelectedRecordIds(new Set());
    } catch (error) {
      setBulkDeleteError(presentCoreError(messages, locale, error, messages.shell.operationFailed));
    } finally {
      setIsBulkDeleting(null);
    }
  };

  const quickUpdateView = async (config: ViewConfigVO): Promise<boolean> => {
    if (!activeView || quickUpdatingFieldId) {
      return false;
    }
    setViewActionError(null);
    try {
      await onUpdateView(
        activeView,
        {
          config: getViewConfigPatch(
            activeView.config,
            canonicalizeViewFieldConfig(config, allFields),
          ),
        },
        { mergeImmediately: true },
      );
      return true;
    } catch (error) {
      setViewActionError(
        presentCoreError(messages, locale, error, messages.base.failedQuickViewUpdate),
      );
      return false;
    } finally {
      setQuickUpdatingFieldId(null);
    }
  };

  const submitViewControls = async (config: Partial<ViewConfigVO>, options?: ViewSubmitOptions) => {
    if (!activeView) {
      return;
    }
    setViewActionError(null);
    await onUpdateView(
      activeView,
      {
        config,
      },
      options,
    );
  };

  // Virtualize only long lists (small tables — the common case — render plainly
  // and are untouched). Rows are absolutely positioned inside a spacer; the grid
  // template + sticky first column are preserved.
  const shouldVirtualize = bodyItems.length >= VIRTUALIZE_ROW_THRESHOLD;
  const tableRootRef = useRef<HTMLDivElement>(null);
  const horizontalScrollRef = useRef<HTMLDivElement>(null);
  const horizontalScrollId = useId();
  const gridHeaderRef = useRef<HTMLDivElement>(null);
  const requestedHighlight = new URLSearchParams(currentSearch).get("highlightField");
  const highlightAvailable = fields.some((field) => field.slug === requestedHighlight);
  useEffect(() => {
    if (!requestedHighlight) {
      setHighlightedFieldSlug(null);
      return;
    }
    const consumeLocator = () => {
      const params = new URLSearchParams(currentSearch);
      params.delete("highlightField");
      const query = params.toString();
      navigate(`${location.split("?")[0]}${query ? `?${query}` : ""}`, { replace: true });
    };
    // Card and timeline views have no table column to focus.
    if (activeView?.type && activeView.type !== "table") {
      setHighlightedFieldSlug(null);
      consumeLocator();
      return;
    }
    if (!highlightAvailable) {
      setHighlightedFieldSlug(null);
      return;
    }
    // The records response can arrive after the schema/header. Wait for it so
    // the saved-scroll restoration does not reset a newly revealed column.
    if (pagination?.isLoading) return;
    const header = Array.from(
      horizontalScrollRef.current?.querySelectorAll<HTMLElement>("[data-field-slug]") ?? [],
    ).find((element) => element.dataset.fieldSlug === requestedHighlight);
    if (!header) return;
    let timeout: number | undefined;
    // The layout effect below replays browser-restored scroll in its own frame.
    // Queue after that replay; explicit new-field navigation takes precedence.
    const frame = requestAnimationFrame(() => {
      setHighlightedFieldSlug(requestedHighlight);
      header.scrollIntoView?.({
        behavior: reduceMotion ? "instant" : "smooth",
        block: "nearest",
        inline: "center",
      });
      header.focus({ preventScroll: true });
      timeout = window.setTimeout(() => {
        setHighlightedFieldSlug(null);
        consumeLocator();
      }, 3500);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [
    activeView?.type,
    currentSearch,
    highlightAvailable,
    location,
    navigate,
    pagination?.isLoading,
    reduceMotion,
    requestedHighlight,
  ]);
  const viewTabsRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [listScrollMargin, setListScrollMargin] = useState(0);
  // Child layout effects run before the ancestor's ref is attached. Resolve the
  // existing DOM ancestor too, so initial scroll subscriptions are not skipped.
  const getScrollElement = useCallback(
    () =>
      scrollElementRef.current ??
      tableRootRef.current?.closest<HTMLElement>("[data-base-detail-scroll]") ??
      null,
    [scrollElementRef],
  );
  // The horizontal overflow container prevents CSS sticky from following the
  // outer vertical scroller. Move the real header with that scroller instead,
  // retaining the same columns, interactions and horizontal alignment.
  // biome-ignore lint/correctness/useExhaustiveDependencies: switching views remounts the header and grid.
  useLayoutEffect(() => {
    const header = gridHeaderRef.current;
    // Parent refs are attached after child layout effects; the DOM ancestor is
    // already present even when a cached page needs no subsequent render.
    const scrollElement =
      getScrollElement() ?? header?.closest<HTMLElement>("[data-base-detail-scroll]");
    const grid = gridRef.current;
    const toolbar = tableRootRef.current?.querySelector<HTMLElement>(
      '[data-testid="base-sticky-toolbar"]',
    );
    if (!scrollElement || !header || !grid || !toolbar) return;
    let offset = 0;
    let frame = 0;
    const update = () => {
      frame = 0;
      const headerRect = header.getBoundingClientRect();
      const naturalTop = headerRect.top - offset;
      const targetTop = scrollElement.getBoundingClientRect().top + toolbar.offsetHeight;
      offset = Math.max(
        0,
        Math.min(
          targetTop - naturalTop,
          grid.getBoundingClientRect().bottom - naturalTop - headerRect.height,
        ),
      );
      header.style.transform = `translateY(${offset}px)`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    scrollElement.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(toolbar);
    observer?.observe(grid);
    update();
    return () => {
      scrollElement.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      header.style.transform = "";
    };
  }, [getScrollElement, activeView?.type, bodyItems.length]);
  // Measure where the row list starts relative to the (ancestor) scroll viewport,
  // so virtualized rows sit correctly beneath the base header + toolbar.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the list toggles / row count changes.
  useLayoutEffect(() => {
    const scrollEl = getScrollElement();
    if (shouldVirtualize && listRef.current && scrollEl) {
      const margin =
        listRef.current.getBoundingClientRect().top -
        scrollEl.getBoundingClientRect().top +
        scrollEl.scrollTop;
      setListScrollMargin(margin);
    }
  }, [
    shouldVirtualize,
    bodyItems.length,
    columnTemplate,
    getScrollElement,
    selectedRecords.length,
  ]);
  // Group header/footer rows are shorter than record rows; keying items by
  // identity keeps the estimates attached to the right row when groups move.
  const estimateBodyItemSize = useCallback(
    (index?: number) => {
      const item = index === undefined ? undefined : bodyItems[index];
      return item?.kind === "group"
        ? GRID_GROUP_HEADER_HEIGHT
        : item?.kind === "group-footer"
          ? GRID_GROUP_FOOTER_HEIGHT
          : rowHeight;
    },
    [bodyItems, rowHeight],
  );
  const getBodyItemKey = useCallback(
    (index: number) => bodyItems[index]?.key ?? index,
    [bodyItems],
  );
  const rowVirtualizer = useVirtualizer({
    count: bodyItems.length,
    getScrollElement,
    estimateSize: estimateBodyItemSize,
    getItemKey: getBodyItemKey,
    overscan: 12,
    scrollMargin: listScrollMargin,
  });
  const previousRowHeight = useRef(rowHeight);
  const scrollSnapshot = useRef<{ scrollTop: number; rowHeight: number } | null>(null);
  useLayoutEffect(() => {
    const scrollElement = getScrollElement();
    if (!scrollElement) return;
    const remember = () => {
      scrollSnapshot.current = {
        scrollTop: scrollElement.scrollTop,
        rowHeight: previousRowHeight.current,
      };
    };
    if (!scrollSnapshot.current) remember();
    scrollElement.addEventListener("scroll", remember, { passive: true });
    return () => scrollElement.removeEventListener("scroll", remember);
  }, [getScrollElement]);
  // Inserting a group's rows above the viewport must not move the row the
  // person was reading. Sizes are fixed for all three body item kinds, so
  // preserve the first visible item's key and its offset across updates.
  const previousGroupedItems = useRef<{
    items: GridBodyItem[];
    margin: number;
    rowHeight: number;
    scope: string | null;
  } | null>(null);
  // Separate from `scrollSnapshot`: that one belongs to the row-height effect
  // below, which uses it to tell a pre-commit scroll position from one already
  // compensated here. Writing it from this effect would defeat that check.
  const groupedScrollTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const scrollElement = getScrollElement();
    if (!scrollElement) return;
    const remember = () => {
      groupedScrollTop.current = scrollElement.scrollTop;
    };
    remember();
    scrollElement.addEventListener("scroll", remember, { passive: true });
    return () => scrollElement.removeEventListener("scroll", remember);
  }, [getScrollElement]);
  useLayoutEffect(() => {
    const scrollElement = getScrollElement();
    const list = listRef.current;
    if (!scrollElement || !list || !isGrouped) {
      previousGroupedItems.current = null;
      return;
    }
    const margin =
      list.getBoundingClientRect().top -
      scrollElement.getBoundingClientRect().top +
      scrollElement.scrollTop;
    const previous = previousGroupedItems.current;
    const size = (item: GridBodyItem, height: number) =>
      item.kind === "group"
        ? GRID_GROUP_HEADER_HEIGHT
        : item.kind === "group-footer"
          ? GRID_GROUP_FOOTER_HEIGHT
          : height;
    // A row-height change is the other effect's job; anchoring across it would
    // compensate twice.
    if (
      previous &&
      previous.scope === groupedScope &&
      previous.items !== bodyItems &&
      previous.rowHeight === rowHeight
    ) {
      const target = anchoredScrollTop({
        previousItems: previous.items.map((item) => ({
          key: item.key,
          size: size(item, previous.rowHeight),
        })),
        nextItems: bodyItems.map((item) => ({ key: item.key, size: size(item, rowHeight) })),
        previousMargin: previous.margin,
        nextMargin: margin,
        // The last scroll event is the pre-commit position: shrinking the spacer
        // may already have clamped the DOM's own scrollTop.
        scrollTop: groupedScrollTop.current ?? scrollElement.scrollTop,
      });
      if (target !== null) {
        scrollElement.scrollTop = target;
        groupedScrollTop.current = scrollElement.scrollTop;
      }
    }
    previousGroupedItems.current = { items: bodyItems, margin, rowHeight, scope: groupedScope };
  }, [bodyItems, getScrollElement, groupedScope, isGrouped, rowHeight]);
  useLayoutEffect(() => {
    const previous = previousRowHeight.current;
    previousRowHeight.current = rowHeight;
    if (previous === rowHeight) return;
    const scrollElement = getScrollElement();
    // Read the last pre-commit scroll event: shrinking the spacer may already
    // have clamped the DOM's scrollTop before this layout effect runs.
    const oldScrollTop =
      scrollSnapshot.current?.rowHeight === previous
        ? scrollSnapshot.current.scrollTop
        : (scrollElement?.scrollTop ?? 0);
    const offset = Math.max(0, oldScrollTop - listScrollMargin);
    const recordOffset = offset / previous;
    rowVirtualizer.measure?.();
    if (scrollElement && offset > 0) {
      scrollElement.scrollTop = listScrollMargin + recordOffset * rowHeight;
    }
    scrollSnapshot.current = {
      scrollTop: scrollElement?.scrollTop ?? 0,
      rowHeight,
    };
  }, [getScrollElement, listScrollMargin, rowHeight, rowVirtualizer]);

  // In-cell editing (Airtable/Notion conventions). Only for someone who can at
  // least propose on this Base, on a screen with a real pointer, in the table
  // view, and only when the host wires the write. Everyone else gets the grid
  // exactly as before: every cell opens the record.
  const hasFinePointer = useHasFinePointer();
  const inlineEditCopy = useInlineCellEditMessages();
  const gridRef = useRef<HTMLDivElement>(null);
  const gridHelpId = useId();
  const canEditCells =
    canPropose &&
    hasFinePointer &&
    Boolean(onUpdateRecordCell && base) &&
    (!activeView?.type || activeView.type === "table");
  const openRecordFromGrid = useCallback(
    (record: RecordVO) => {
      if (onOpenRecord) {
        onOpenRecord(record);
        return;
      }
      navigate(
        mergeSearchIntoHref(
          withSourceView(`/base/${base?.slug ?? record.base.slug}/${record.id}`, sourceViewSlug),
          currentSearch,
        ),
      );
    },
    [base?.slug, currentSearch, navigate, onOpenRecord, sourceViewSlug],
  );
  const ensureRowVisible = useCallback(
    (rowIndex: number) => {
      if (!shouldVirtualize) return;
      // Editing addresses rows by record; grouped bodies interleave header rows.
      const recordId = tableRecords[rowIndex]?.id;
      const itemIndex = grouping
        ? bodyItems.findIndex((item) => item.kind === "record" && item.record.id === recordId)
        : rowIndex;
      if (itemIndex >= 0) rowVirtualizer.scrollToIndex?.(itemIndex, { align: "auto" });
    },
    [bodyItems, grouping, rowVirtualizer, shouldVirtualize, tableRecords],
  );
  useLayoutEffect(() => {
    if (!viewState || grouping) return;
    viewState.focusRecord = (id) => {
      const index = tableRecords.findIndex((record) => record.id === id);
      if (index < 0) return;
      ensureRowVisible(index);
      // Give the virtualizer time to mount an offscreen row after the dialog exits.
      let attempts = 0;
      const focus = () => {
        const grid = gridRef.current;
        if (!grid) return;
        const trigger = Array.from(grid.querySelectorAll<HTMLElement>("[data-expand-record]")).find(
          (button) => button.dataset.expandRecord === id,
        );
        if (trigger) {
          trigger.scrollIntoView?.({ block: "center", inline: "nearest" });
          trigger.focus({ preventScroll: true });
        } else if (attempts++ < 6) {
          requestAnimationFrame(focus);
        }
      };
      requestAnimationFrame(focus);
    };
    return () => {
      delete viewState.focusRecord;
    };
  }, [ensureRowVisible, grouping, tableRecords, viewState]);
  const formatCellSaveError = useCallback(
    (error: unknown) => presentCoreError(messages, locale, error, messages.shell.operationFailed),
    [locale, messages],
  );
  const resolveFieldName = useCallback(
    (field: BaseFieldVO) => resolveIString(field.name),
    [resolveIString],
  );
  const gridEditing = useBaseGridEditing({
    canMerge: hasApiKeyLevel(basePermissionLevel, "write"),
    canEditField: (field) => field.type !== "attachment" || Boolean(onUploadAttachment),
    enabled: canEditCells,
    ensureRowVisible,
    fields,
    formatSaveError: formatCellSaveError,
    gridRef,
    onOpenRecord: openRecordFromGrid,
    onUpdateRecordCell,
    proposalScope: viewState?.scope ?? currentSearch,
    records: tableRecords,
    resolveFieldName,
  });
  // One tab stop for the whole grid: the active cell, else the first cell.
  const activeCellVisible =
    gridEditing.active !== null &&
    tableRecords.some((record) => record.id === gridEditing.active?.recordId) &&
    fields.some((field) => field.slug === gridEditing.active?.fieldSlug);
  const firstRecord = tableRecords[0];
  const firstField = fields[0];
  const gridEditingContext: BaseGridEditingContextValue | null = canEditCells
    ? {
        ...gridEditing,
        tabStopKey:
          activeCellVisible && gridEditing.active
            ? gridCellKey(gridEditing.active.recordId, gridEditing.active.fieldSlug)
            : firstRecord && firstField
              ? gridCellKey(firstRecord.id, firstField.slug)
              : null,
      }
    : null;

  // Every body row, grouped or not, renders here — records through the one
  // `BusaBaseRecordRow`, so editing, selection and opening work inside groups.
  const renderBodyItem = (item: GridBodyItem, index: number, style?: CSSProperties) => {
    if (item.kind === "group" && grouping) {
      return (
        <GridGroupHeaderRow
          columnTemplate={columnTemplate}
          fields={fields}
          group={item.group}
          grouping={grouping}
          hasSelectionColumn={selectionEnabled}
          key={item.key}
          onToggle={() => groupedData?.toggleCollapsed(item.group.id)}
          onVisible={() => groupedData?.activateGroup(item.group.id)}
          rowIndex={index + 2}
          stickyClassName={`sticky z-10 border-border/60 border-r bg-muted ${leadingColumnsOffset(selectionEnabled)}`}
          style={style}
          summaries={fieldSummaries}
        />
      );
    }
    if (item.kind === "group-footer") {
      return (
        <GridGroupFooterRow
          columnCount={fields.length + Number(selectionEnabled)}
          group={item.group}
          key={item.key}
          onLoadMore={() => groupedData?.loadMore(item.group.id)}
          onRetry={() => groupedData?.retry()}
          rowIndex={index + 2}
          style={style}
        />
      );
    }
    if (item.kind !== "record") return null;
    return (
      <BusaBaseRecordRow
        baseSlug={base?.slug}
        client={client}
        columnTemplate={columnTemplate}
        fields={fields}
        grid={gridEditingContext}
        key={item.key}
        onOpenRecord={onOpenRecord}
        onUploadAttachment={onUploadAttachment}
        onToggleSelected={toggleRecordSelected}
        record={item.record}
        relationRecords={tableRelationRecords}
        rowIndex={index + 2}
        rowHeight={rowHeight}
        selectable={selectionEnabled}
        selected={selectedRecordIds.has(item.record.id)}
        style={style}
      />
    );
  };

  useLayoutEffect(() => {
    if (activeView?.type && activeView.type !== "table") return;
    const element = horizontalScrollRef.current;
    if (!viewState || !element || pagination?.isLoading) return;
    const savedLeft = viewState.scrollLeft;
    let restoring = savedLeft > 0;
    element.scrollLeft = savedLeft;
    const frame = restoring
      ? requestAnimationFrame(() => {
          element.scrollLeft = savedLeft;
          restoring = false;
        })
      : null;
    const save = () => {
      if (!restoring) viewState.scrollLeft = element.scrollLeft;
    };
    element.addEventListener("scroll", save, { passive: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      element.removeEventListener("scroll", save);
    };
  }, [viewState, pagination?.isLoading, activeView?.type]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: route changes must reveal the newly active tab.
  useEffect(() => {
    // Revealing the tab on a remount would scroll the restored table back up.
    if (viewState && (viewState.scrollTop > 0 || viewState.scrollLeft > 0)) return;
    viewTabsRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeView?.id, base?.id, viewState]);

  return (
    <div className="@container/base-toolbar" ref={tableRootRef}>
      <div className="sticky top-0 z-40 bg-background pt-3" data-testid="base-sticky-toolbar">
        <div
          className="mb-3 flex min-w-0 flex-col gap-2 @3xl/base-toolbar:flex-row @3xl/base-toolbar:items-center @3xl/base-toolbar:gap-3"
          data-testid="base-toolbar-layout"
        >
          <div
            className="order-2 flex min-w-0 items-center gap-1 @3xl/base-toolbar:order-1 @3xl/base-toolbar:flex-1"
            data-testid="base-view-navigation"
          >
            <nav
              aria-label={messages.recordView.view}
              className="flex h-8 min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              data-testid="base-view-tabs"
              ref={viewTabsRef}
            >
              {base ? (
                <BaseViewTabs
                  activeViewId={activeView?.id ?? null}
                  base={base}
                  canReorder={canReorderViews}
                  currentSearch={currentSearch}
                  onReorder={onReorderView}
                  views={views}
                />
              ) : null}
            </nav>
            {base && canPropose ? (
              <button
                aria-label={messages.base.newView}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                data-testid="base-new-view-button"
                onClick={() => setEditingViewMode("create")}
                title={messages.base.newView}
                type="button"
              >
                <Plus size={13} />
              </button>
            ) : null}
          </div>
          <div
            className="order-1 flex h-8 min-w-0 items-center justify-between gap-2 @3xl/base-toolbar:order-2 @3xl/base-toolbar:shrink-0 @3xl/base-toolbar:justify-start"
            data-testid="base-record-actions"
          >
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs @3xl/base-toolbar:flex-none">
              {(() => {
                if (viewLoadsRecords) {
                  if (recordFind?.isPending) return findMessages.searching;
                  if (currentCollectionStatus?.isError) return messages.shell.operationFailed;
                  if (!currentCollectionStatus || currentCollectionStatus.isFetching) {
                    return recordFind?.hasQuery ? findMessages.searching : messages.common.loading;
                  }
                  if (currentCollectionStatus.total === undefined) {
                    return activeView?.type === "calendar"
                      ? messages.base.calendarNoDate
                      : activeView?.type === "gantt"
                        ? messages.base.ganttNoDates
                        : messages.base.kanbanNoSelect;
                  }
                  return fmt(messages.base.recordCount, {
                    count: currentCollectionStatus.totalCapped
                      ? `${currentCollectionStatus.total}+`
                      : currentCollectionStatus.total,
                    plural: currentCollectionStatus.total === 1 ? "" : "s",
                  });
                }
                if (grouping) {
                  if (groupedData?.status === "error") return messages.shell.operationFailed;
                  if (tablePending) {
                    return recordFind?.hasQuery ? findMessages.searching : messages.common.loading;
                  }
                  return fmt(messages.base.recordCount, {
                    count: groupedData?.total ?? 0,
                    plural: groupedData?.total === 1 ? "" : "s",
                  });
                }
                if (recordFind && pagination?.error) return messages.shell.operationFailed;
                if (recordFind && recordsPending) return findMessages.searching;
                const displayCount = pagination?.total ?? records.length;
                return fmt(messages.base.recordCount, {
                  count: pagination?.totalCapped ? `${displayCount}+` : displayCount,
                  plural: displayCount === 1 ? "" : "s",
                });
              })()}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {!isAnon &&
              ((activeView && canPropose) ||
                archivedViews.length > 0 ||
                archivedRecords.length > 0) ? (
                <details className="relative">
                  <summary
                    aria-label={messages.base.viewActions}
                    className="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&::-webkit-details-marker]:hidden"
                    data-testid="active-view-actions"
                    title={messages.base.viewActions}
                  >
                    <MoreHorizontal size={15} />
                  </summary>
                  <div className="absolute right-0 z-50 mt-1 w-max min-w-48 max-w-72 rounded-md border border-border/70 bg-card p-1 shadow-md">
                    {activeView && canPropose ? (
                      <>
                        <button
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-medium text-foreground text-xs transition-colors hover:bg-accent"
                          onClick={(event) => {
                            setEditingViewMode("edit");
                            event.currentTarget.closest("details")?.removeAttribute("open");
                          }}
                          type="button"
                        >
                          <PenLine size={13} />
                          {messages.base.editView}
                        </button>
                        <button
                          aria-describedby={activeViewIsLastView ? lastViewDeleteHintId : undefined}
                          className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-medium text-rejected-strong text-xs transition-colors hover:bg-rejected/17 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
                          data-testid="delete-view-menu-item"
                          disabled={isDeletingView || activeViewIsLastView}
                          onClick={(event) => {
                            setConfirmDeleteView(activeView);
                            event.currentTarget.closest("details")?.removeAttribute("open");
                          }}
                          title={
                            activeViewIsLastView ? messages.base.lastViewCannotBeDeleted : undefined
                          }
                          type="button"
                        >
                          <Trash2 size={13} />
                          {isDeletingView ? messages.common.deleting : messages.base.deleteView}
                        </button>
                        {activeViewIsLastView ? (
                          <p
                            className="max-w-64 px-2 pb-1 text-muted-foreground text-xs leading-snug"
                            id={lastViewDeleteHintId}
                          >
                            {messages.base.lastViewCannotBeDeleted}
                          </p>
                        ) : null}
                      </>
                    ) : null}
                    {archivedViews.length > 0 ? (
                      <button
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-medium text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground ${
                          activeView && canPropose ? "mt-1 border-border/60 border-t pt-2" : ""
                        }`}
                        data-testid="archived-views-menu-item"
                        onClick={(event) => {
                          setShowArchivedViews(true);
                          event.currentTarget.closest("details")?.removeAttribute("open");
                        }}
                        type="button"
                      >
                        <Archive size={13} />
                        {fmt(messages.base.archivedViewsCount, {
                          count: archivedViews.length,
                          plural: archivedViews.length === 1 ? "" : "s",
                        })}
                      </button>
                    ) : null}
                    {archivedRecords.length > 0 ? (
                      <button
                        className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-medium text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground ${
                          activeView && canPropose && archivedViews.length === 0
                            ? "mt-1 border-border/60 border-t pt-2"
                            : ""
                        }`}
                        data-testid="archived-records-menu-item"
                        onClick={(event) => {
                          setShowArchivedRecords((v) => !v);
                          event.currentTarget.closest("details")?.removeAttribute("open");
                        }}
                        type="button"
                      >
                        {showArchivedRecords ? <EyeOff size={13} /> : <Archive size={13} />}
                        {showArchivedRecords
                          ? messages.base.hideArchivedRecords
                          : fmt(messages.base.showArchivedRecords, {
                              count: archivedRecords.length,
                            })}
                      </button>
                    ) : null}
                  </div>
                </details>
              ) : null}
              {base && canPropose && onImportRecords ? (
                /* Ghost (no border, no fill) so "New record" stays the one primary action. */
                <button
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground"
                  data-testid="import-records"
                  onClick={() => setIsImportOpen(true)}
                  type="button"
                >
                  <Upload size={13} />
                  {messages.base.importRecords}
                </button>
              ) : null}
              {base && canPropose ? (
                <Link
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-foreground px-2.5 font-medium text-background text-xs transition-colors hover:bg-foreground/85"
                  href={mergeSearchIntoHref(
                    withSourceView(`/base/${base.slug}/new`, sourceViewSlug),
                    currentSearch,
                  )}
                >
                  <Plus size={13} />
                  {messages.base.newRecord}
                </Link>
              ) : null}
            </div>
          </div>
        </div>
        {activeView && !isAnon ? (
          <ViewConfigToolbar
            config={activeView.config}
            fields={allFields}
            onOpen={(section) => setViewEditorRequest({ section, source: "toolbar" })}
            trailingControl={
              tableRecordFindControl ? (
                <RecordFind
                  control={tableRecordFindControl}
                  fields={allFields}
                  visibleSlugs={fields.map((field) => field.slug)}
                />
              ) : undefined
            }
          >
            {activeView.type === "table" && canPropose ? (
              <GridRowHeightControl
                key={activeView.id}
                disabled={quickUpdatingFieldId !== null}
                value={
                  isGridRowHeight(activeView.config.rowHeight)
                    ? activeView.config.rowHeight
                    : "medium"
                }
                onSubmit={async (height, mergeImmediately) => {
                  await onUpdateView(
                    activeView,
                    { config: { rowHeight: height } },
                    { mergeImmediately, preserveLocation: true },
                  );
                }}
              />
            ) : null}
            {activeView.type === "table" && (canPropose || onLocalGroupingChange) ? (
              <GridGroupControl
                key={`group:${activeView.id}`}
                disabled={quickUpdatingFieldId !== null}
                fields={getGroupableFields(allFields)}
                hasStoredGrouping={Boolean(activeView.config.groupBy?.length)}
                localOnly={!canPropose}
                value={grouping}
                onSubmit={async (groupBy, mergeImmediately) => {
                  if (!canPropose) {
                    onLocalGroupingChange?.(groupBy);
                    return;
                  }
                  await onUpdateView(
                    activeView,
                    { config: { groupBy } },
                    { mergeImmediately, preserveLocation: true },
                  );
                }}
              />
            ) : null}
          </ViewConfigToolbar>
        ) : base && !activeView ? (
          // Only the view-less fallback (a Base with no saved view at all). A
          // read-only visitor looking at a saved view is not missing one, and a
          // Base now opens on its leftmost view, so they would otherwise be told
          // to "open a saved view" while already on one.
          <div
            className="mb-3 flex h-7 min-w-0 items-center gap-2 [@media(pointer:coarse)]:h-11"
            data-testid="view-control-toolbar-readonly"
          >
            <Columns3 className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
              {messages.base.savedViewToolbarRequired}
            </span>
            {tableRecordFindControl ? (
              <RecordFind
                control={tableRecordFindControl}
                fields={allFields}
                visibleSlugs={fields.map((field) => field.slug)}
              />
            ) : null}
          </div>
        ) : tableRecordFindControl ? (
          <div
            className="mb-3 flex h-7 min-w-0 items-center [@media(pointer:coarse)]:h-11"
            data-testid="view-control-toolbar-readonly"
          >
            <RecordFind
              control={tableRecordFindControl}
              fields={allFields}
              visibleSlugs={fields.map((field) => field.slug)}
            />
          </div>
        ) : null}
        {(!activeView || activeView.type === "table") &&
        selectionEnabled &&
        selectedRecords.length > 0 &&
        !tablePending ? (
          <div
            className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs"
            data-testid="base-bulk-toolbar"
          >
            <span className="font-medium text-foreground">
              {fmt(messages.base.selectedRecordsCount, { count: selectedRecords.length })}
            </span>
            <button
              className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => setSelectedRecordIds(new Set())}
              type="button"
            >
              {messages.base.clearSelection}
            </button>
            {/* Edit sits LEFT of delete so the destructive action stays
                  rightmost, matching how the node menu keeps Delete last. */}
            {onUpdateRecords && base ? (
              <button
                className="ml-auto rounded-md border border-border/70 bg-card px-2.5 py-1 font-medium text-xs transition-colors hover:bg-accent"
                data-testid="bulk-edit-selected"
                onClick={() => setIsBulkEditOpen(true)}
                type="button"
              >
                {messages.base.editSelectedRecords}
              </button>
            ) : null}
            <div className={onUpdateRecords && base ? "" : "ml-auto"}>
              <SplitSubmitButton
                changeRequestAction={{
                  label: fmt(messages.base.submitDeleteRecordsRequest, {
                    count: selectedRecords.length,
                    plural: selectedRecords.length === 1 ? "" : "s",
                  }),
                  loadingLabel: messages.base.submittingDeleteRecordsRequest,
                  isLoading: isBulkDeleting === "changeRequest",
                  onSubmit: () => void runBulkDelete(false),
                }}
                dropdownPosition="below"
                hint={messages.base.bulkDeleteHint}
                immediateAction={{
                  label: fmt(messages.base.deleteRecordsNow, { count: selectedRecords.length }),
                  loadingLabel: messages.base.deletingRecordsNow,
                  isLoading: isBulkDeleting === "immediate",
                  onSubmit: () => void runBulkDelete(true),
                }}
              />
            </div>
          </div>
        ) : null}
        {(!activeView || activeView.type === "table") && bulkDeleteError ? (
          <div className="mb-2 text-rejected-strong text-xs">{bulkDeleteError}</div>
        ) : null}
      </div>
      <ViewConfigEditorDialog
        client={client}
        fields={allFields}
        onClose={() => setViewEditorRequest(null)}
        onSubmit={submitViewControls}
        request={viewEditorRequest}
        view={activeView}
      />
      {base && editingViewMode ? (
        <ViewChangeRequestDialog
          base={base}
          mode={editingViewMode}
          onCancel={() => setEditingViewMode(null)}
          onCreateView={onCreateView}
          onSubmitted={() => setEditingViewMode(null)}
          onUpdateView={onUpdateView}
          view={editingViewMode === "edit" ? activeView : null}
        />
      ) : null}
      {viewActionError ? (
        <div className="mb-3 text-rejected-strong text-sm">{viewActionError}</div>
      ) : null}
      <ConfirmActionDialog
        body={
          confirmDeleteView
            ? fmt(messages.base.deleteViewRequestBody, { name: confirmDeleteView.name })
            : ""
        }
        confirmLabel={messages.base.createDeleteRequestLabel}
        onCancel={() => setConfirmDeleteView(null)}
        onConfirm={() => {
          if (!confirmDeleteView) {
            return;
          }
          setIsDeletingView(true);
          setViewActionError(null);
          onDeleteView(confirmDeleteView)
            .then(() => setConfirmDeleteView(null))
            .catch((error) => {
              setViewActionError(
                presentCoreError(messages, locale, error, messages.base.deleteView),
              );
            })
            .finally(() => setIsDeletingView(false));
        }}
        open={confirmDeleteView !== null}
        pending={isDeletingView}
        title={messages.base.createDeleteRequestTitle}
      />
      {showArchivedViews && archivedViews.length > 0 ? (
        <Dialog
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setShowArchivedViews(false);
            }
          }}
          open
        >
          <DialogContent
            aria-describedby={undefined}
            className="w-[calc(100%-2rem)] sm:max-w-md"
            data-testid="archived-views-dialog"
          >
            <DialogTitle className="text-base">{messages.base.archivedViews}</DialogTitle>
            <div className="max-h-[60vh] divide-y divide-border/40 overflow-y-auto">
              {archivedViews.map((view) => (
                <div
                  className="flex items-center justify-between gap-3 py-2"
                  data-archived-view-id={view.id}
                  key={view.id}
                >
                  <span className="min-w-0 truncate text-muted-foreground text-sm">
                    {view.name}
                  </span>
                  {onRestoreView && canPropose ? (
                    <button
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-border/60 bg-card px-2 py-1 text-xs transition-colors hover:bg-accent disabled:opacity-50"
                      disabled={restoringViewId === view.id}
                      onClick={() => {
                        setRestoringViewId(view.id);
                        onRestoreView(view).finally(() => setRestoringViewId(null));
                      }}
                      type="button"
                    >
                      <RotateCcw className="size-3" />
                      {restoringViewId === view.id
                        ? messages.common.restoring
                        : messages.common.restore}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {activeView?.type === "gallery" ? (
        <BusaBaseGallery
          activeView={activeView}
          archivedRecords={archivedRecords}
          base={base}
          fields={fields}
          onRestoreRecord={canPropose ? onRestoreRecord : undefined}
          relationRecords={relationRecords}
          records={records}
          pagination={pagination}
          recordFind={recordFind}
          findOutside={findOutside}
          showArchivedRecords={showArchivedRecords}
        />
      ) : activeView?.type === "kanban" ? (
        <BusaBaseKanban
          activeView={activeView}
          base={base}
          client={client}
          fields={fields}
          onMoveRecord={onMoveRecord}
          onOpenRecord={onOpenRecord}
          onCollectionStatusChange={setCollectionStatus}
          queryScope={collectionQueryScope}
          recordFind={recordFind}
        />
      ) : activeView?.type === "calendar" ? (
        <BusaBaseCalendar
          activeView={activeView}
          base={base}
          client={client}
          fields={fields}
          onCollectionStatusChange={setCollectionStatus}
          onOpenRecord={onOpenRecord}
          onPatchRecord={onPatchRecord}
          queryScope={collectionQueryScope}
          recordFind={recordFind}
        />
      ) : activeView?.type === "gantt" ? (
        <BusaBaseGantt
          activeView={activeView}
          base={base}
          client={client}
          fields={fields}
          onCollectionStatusChange={setCollectionStatus}
          onPatchRecord={onPatchRecord}
          queryScope={collectionQueryScope}
          recordFind={recordFind}
        />
      ) : (
        <>
          {grouping && groupedScope && base && activeView ? (
            <GroupedGridDataSource
              aggregates={summaryAggregates}
              base={base}
              client={client}
              find={recordFind?.input}
              grouping={grouping}
              key={groupedScope}
              listMode="table"
              onChange={setGroupedState}
              scope={groupedScope}
              viewId={activeView.id}
            />
          ) : null}
          <div
            className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            data-base-table-scroll
            id={horizontalScrollId}
            ref={horizontalScrollRef}
          >
            {onUpdateRecords && base ? (
              <BulkEditRecordsDialog
                base={base}
                client={client}
                onOpenChange={setIsBulkEditOpen}
                onSubmit={onUpdateRecords}
                open={isBulkEditOpen}
                records={selectedRecords}
              />
            ) : null}
            {onImportRecords && base ? (
              <ImportRecordsDialog
                base={base}
                onOpenChange={setIsImportOpen}
                onSubmit={onImportRecords}
                open={isImportOpen}
              />
            ) : null}
            {canEditCells ? (
              <>
                <InlineEditNotice
                  notice={gridEditing.notice}
                  onDismiss={gridEditing.dismissNotice}
                />
                <p className="sr-only" id={gridHelpId}>
                  {inlineEditCopy.gridHelp}
                </p>
              </>
            ) : null}
            <div
              aria-busy={tablePending}
              aria-colcount={fields.length + Number(selectionEnabled)}
              aria-describedby={canEditCells ? gridHelpId : undefined}
              aria-rowcount={
                1 + bodyItems.length + (showArchivedRecords ? archivedRecords.length : 0)
              }
              className="w-max min-w-full border-border/50 border-l border-t"
              data-inline-editing={canEditCells ? "true" : undefined}
              data-testid="base-records-grid"
              data-row-height={activeView?.config.rowHeight ?? "medium"}
              onKeyDown={canEditCells ? gridEditing.handleGridKeyDown : undefined}
              ref={gridRef}
              role="grid"
            >
              <div
                aria-rowindex={1}
                className="relative z-30 grid h-9 items-stretch border-border/50 border-b bg-muted text-muted-foreground text-xs"
                ref={gridHeaderRef}
                role="row"
                style={{ gridTemplateColumns: columnTemplate }}
                tabIndex={-1}
              >
                {selectionEnabled ? (
                  <div
                    className={`flex items-center justify-center ${baseTableSelectionStickyHeaderClassName}`}
                    role="columnheader"
                    tabIndex={-1}
                  >
                    <input
                      aria-label={messages.base.selectAllRecords}
                      checked={allRecordsSelected}
                      className="size-3.5 cursor-pointer accent-foreground"
                      data-testid="base-select-all"
                      disabled={tablePending}
                      onChange={toggleSelectAllRecords}
                      type="checkbox"
                    />
                  </div>
                ) : null}
                {fields.map((field, index) => (
                  <FieldColumnHeader
                    actionsDisabled={quickUpdatingFieldId !== null}
                    layoutEditable={canPropose}
                    activeView={activeView}
                    allFields={allFields}
                    baseName={base?.name ?? records[0]?.base.name ?? ""}
                    baseNodeId={base?.nodeId ?? records[0]?.base.nodeId ?? ""}
                    baseSlug={base?.slug ?? records[0]?.base.slug ?? ""}
                    busy={quickUpdatingFieldId === field.id}
                    field={field}
                    highlighted={field.slug === highlightedFieldSlug}
                    isPrimary={field.id === primaryField?.id}
                    hasSelectionColumn={selectionEnabled}
                    canMoveLeft={
                      field.id !== primaryField?.id && (primaryField ? index > 1 : index > 0)
                    }
                    canMoveRight={field.id !== primaryField?.id && index < fields.length - 1}
                    customWidth={
                      columnWidthDrafts[field.slug] ?? activeView?.config.fieldWidths?.[field.slug]
                    }
                    dragOver={dropTarget?.slug === field.slug}
                    dragging={draggingFieldSlug === field.slug}
                    key={field.id}
                    name={resolveIString(field.name)}
                    onDragEnd={() => {
                      setDraggingFieldSlug(null);
                      setDropTarget(null);
                    }}
                    onDragLeave={() => {
                      if (dropTarget?.slug === field.slug) {
                        setDropTarget(null);
                      }
                    }}
                    onDragOver={(placement) => {
                      if (draggingFieldSlug && draggingFieldSlug !== field.slug) {
                        if (field.id === primaryField?.id && placement === "before") {
                          setDropTarget(null);
                          return;
                        }
                        setDropTarget({ placement, slug: field.slug });
                      }
                    }}
                    onDragStart={() => {
                      setDraggingFieldSlug(field.slug);
                      setDropTarget(null);
                    }}
                    onDrop={(draggedSlug, placement) => {
                      const sourceSlug = draggedSlug || draggingFieldSlug;
                      setDraggingFieldSlug(null);
                      setDropTarget(null);
                      if (
                        !activeView ||
                        !sourceSlug ||
                        sourceSlug === field.slug ||
                        (field.id === primaryField?.id && placement === "before")
                      ) {
                        return;
                      }
                      setQuickUpdatingFieldId(
                        allFields.find((item) => item.slug === sourceSlug)?.id ?? sourceSlug,
                      );
                      void quickUpdateView(
                        moveViewField(
                          activeView.config,
                          allFields,
                          sourceSlug,
                          field.slug,
                          placement,
                        ),
                      );
                    }}
                    onMove={(direction) => {
                      if (!activeView) {
                        return;
                      }
                      const target = fields[index + (direction === "left" ? -1 : 1)];
                      if (!target) {
                        return;
                      }
                      setQuickUpdatingFieldId(field.id);
                      void quickUpdateView(
                        moveViewField(
                          activeView.config,
                          allFields,
                          field.slug,
                          target.slug,
                          direction === "left" ? "before" : "after",
                        ),
                      );
                    }}
                    onOpenViewEditor={(section, focusedFieldId) =>
                      setViewEditorRequest({ focusedFieldId, section, source: "header" })
                    }
                    onQuickUpdate={async (config) => {
                      setQuickUpdatingFieldId(field.id);
                      return quickUpdateView(config);
                    }}
                    onResizeCancel={() =>
                      setColumnWidthDrafts((current) => {
                        const next = { ...current };
                        delete next[field.slug];
                        return next;
                      })
                    }
                    onResizeCommit={(width) => {
                      if (!activeView) {
                        return;
                      }
                      setQuickUpdatingFieldId(field.id);
                      void quickUpdateView(
                        setViewFieldWidth(activeView.config, field.slug, width),
                      ).then((success) => {
                        if (!success) {
                          setColumnWidthDrafts((current) => {
                            const next = { ...current };
                            delete next[field.slug];
                            return next;
                          });
                        }
                      });
                    }}
                    onResizePreview={(width) =>
                      setColumnWidthDrafts((current) => ({ ...current, [field.slug]: width }))
                    }
                    sticky={index === 0}
                  />
                ))}
                {/* Record-status column header disabled — see baseTableStatusCellClassName above.
              <div
                aria-label={messages.base.recordStatus}
                className={baseTableStatusHeaderClassName}
                role="columnheader"
                tabIndex={-1}
              >
                {messages.base.recordStatus}
              </div>
              */}
              </div>
              {tablePending ? (
                <BusaBaseTableRowsSkeleton
                  columnTemplate={columnTemplate}
                  hasSelectionColumn={selectionEnabled}
                  rowHeight={rowHeight}
                />
              ) : grouping && groupedData?.status === "error" ? (
                <div role="rowgroup">
                  <div
                    aria-rowindex={2}
                    className="grid min-h-11 border-border/40 border-b"
                    role="row"
                    style={{ gridTemplateColumns: columnTemplate }}
                    tabIndex={-1}
                  >
                    <div
                      aria-colspan={fields.length + Number(selectionEnabled)}
                      className="flex items-center gap-2 px-2 text-rejected-strong text-sm"
                      data-testid="grid-groups-error"
                      role="gridcell"
                      style={{ gridColumn: `span ${fields.length + Number(selectionEnabled)}` }}
                      tabIndex={-1}
                    >
                      <span role="alert">
                        {presentCoreError(
                          messages,
                          locale,
                          groupedData.error,
                          messages.shell.operationFailed,
                        )}
                      </span>
                      <button
                        className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                        onClick={groupedData.retry}
                        type="button"
                      >
                        {messages.common.retry}
                      </button>
                    </div>
                  </div>
                </div>
              ) : bodyItems.length === 0 ? (
                <div role="rowgroup">
                  <div
                    aria-rowindex={2}
                    className="grid min-h-11 border-border/40 border-b"
                    role="row"
                    style={{ gridTemplateColumns: columnTemplate }}
                    tabIndex={-1}
                  >
                    <div
                      aria-colspan={fields.length + Number(selectionEnabled)}
                      className="flex items-center px-2 text-muted-foreground text-sm"
                      role="gridcell"
                      style={{
                        gridColumn: `span ${fields.length + Number(selectionEnabled)}`,
                      }}
                      tabIndex={-1}
                    >
                      {recordFind?.hasQuery && (grouping || !pagination?.error) ? (
                        <div className="min-w-0 py-2">
                          <span
                            className="flex items-center gap-2"
                            data-testid="base-record-find-empty"
                          >
                            {findMessages.empty}
                            <button
                              className="underline underline-offset-2 hover:text-foreground"
                              onClick={recordFind.clear}
                              type="button"
                            >
                              {findMessages.clear}
                            </button>
                          </span>
                          {findOutside ? (
                            <RecordFindOutsideMatches find={recordFind} scope={findOutside} />
                          ) : null}
                        </div>
                      ) : pagination?.error && !grouping ? null : (
                        messages.base.emptyRecords
                      )}
                    </div>
                  </div>
                </div>
              ) : shouldVirtualize ? (
                <div
                  ref={listRef}
                  className="relative"
                  role="rowgroup"
                  style={{ height: rowVirtualizer.getTotalSize() }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const item = bodyItems[virtualRow.index];
                    if (!item) return null;
                    return renderBodyItem(item, virtualRow.index, {
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualRow.start - rowVirtualizer.options.scrollMargin}px)`,
                    });
                  })}
                </div>
              ) : // Only a grouped grid reads the list's position (scroll anchoring), so
              // an ungrouped one keeps its original flat rows.
              isGrouped ? (
                <div ref={listRef} role="rowgroup">
                  {bodyItems.map((item, index) => renderBodyItem(item, index))}
                </div>
              ) : (
                bodyItems.map((item, index) => renderBodyItem(item, index))
              )}
              {showArchivedRecords && archivedRecords.length > 0
                ? archivedRecords.map((record, archivedIndex) => (
                    <div
                      aria-rowindex={bodyItems.length + archivedIndex + 2}
                      className="group grid items-stretch border-border/60 border-b bg-muted/10 text-sm opacity-60 transition-colors hover:opacity-100"
                      data-record-id={record.id}
                      key={record.id}
                      role="row"
                      style={{ gridTemplateColumns: archivedColumnTemplate, height: rowHeight }}
                      tabIndex={-1}
                    >
                      {selectionEnabled ? (
                        <div
                          className={baseTableSelectionStickyCellClassName}
                          role="gridcell"
                          tabIndex={-1}
                        />
                      ) : null}
                      {fields.map((field, index) => (
                        <RecordTableCell
                          client={client}
                          currentRecordHref={mergeSearchIntoHref(
                            withSourceView(
                              `/base/${base?.slug ?? record.base.slug}/${record.id}`,
                              sourceViewSlug,
                            ),
                            currentSearch,
                          )}
                          field={field}
                          hasSelectionColumn={selectionEnabled}
                          index={index}
                          key={field.id}
                          onOpenRecord={onOpenRecord}
                          record={record}
                          records={relationRecords}
                          rowHeight={rowHeight}
                        />
                      ))}
                      <div className={baseTableStatusCellClassName} role="gridcell" tabIndex={-1}>
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate rounded-md bg-muted/55 px-2 py-0.5 text-muted-foreground text-xs">
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-55" />
                          <span className="truncate">{messages.common.archived}</span>
                        </span>
                        {onRestoreRecord && canPropose ? (
                          <button
                            aria-label={messages.common.restore}
                            className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded border border-border/60 bg-card transition-colors hover:bg-accent disabled:opacity-50"
                            disabled={restoringRecordId === record.id}
                            onClick={() => {
                              setRestoringRecordId(record.id);
                              onRestoreRecord(record).finally(() => setRestoringRecordId(null));
                            }}
                            type="button"
                            title={messages.common.restore}
                          >
                            <RotateCcw className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))
                : null}
              {showArchivedRecords && archivedPagination?.hasMore ? (
                <div className="flex items-center justify-center pt-2">
                  <button
                    className="inline-flex h-8 items-center rounded-md border border-border/70 px-3 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-60"
                    disabled={archivedPagination.isLoadingMore}
                    onClick={() => archivedPagination.loadMore()}
                    type="button"
                  >
                    {archivedPagination.isLoadingMore
                      ? messages.common.loading
                      : messages.search.loadMore}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div className={`sticky bottom-0 z-30 bg-background ${showSummaryFooter ? "mb-5" : ""}`}>
            {showSummaryFooter && activeView && base ? (
              <GridSummaryFooter
                allFields={allFields}
                baseId={base.id}
                canEdit={canPropose}
                canMerge={hasApiKeyLevel(basePermissionLevel, "write")}
                client={client}
                columnTemplate={columnTemplate}
                config={activeView.config}
                fields={fields}
                find={recordFind?.input}
                hasSelectionColumn={selectionEnabled}
                onSubmit={async (summaries, mergeImmediately) => {
                  await onUpdateView(
                    activeView,
                    { config: { fieldSummaries: summaries } },
                    { mergeImmediately, preserveLocation: true },
                  );
                }}
                recordCount={
                  grouping
                    ? groupedData
                      ? { count: groupedData.total }
                      : undefined
                    : pagination
                      ? pagination.isLoading
                        ? undefined
                        : { count: pagination.total, capped: pagination.totalCapped }
                      : { count: records.length }
                }
                scrollSourceRef={horizontalScrollRef}
                viewId={activeView.id}
              />
            ) : null}
            <GridHorizontalScrollbar
              sourceRef={horizontalScrollRef}
              sourceId={horizontalScrollId}
              layoutKey={columnTemplate}
            />
          </div>
        </>
      )}
    </div>
  );
}

interface ViewChangeRequestFormProps {
  base: BaseVO;
  mode: "create" | "edit";
  onCancel: () => void;
  onCreateView: (
    base: BaseVO,
    payload: ViewFormPayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  onSubmitted: () => void;
  onUpdateView: (
    view: ViewVO,
    payload: ViewUpdatePayload,
    options?: ViewSubmitOptions,
  ) => Promise<void>;
  view: ViewVO | null;
}

function ViewChangeRequestDialog(props: ViewChangeRequestFormProps) {
  const nameInputRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          props.onCancel();
        }
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85vh] w-[calc(100%-2rem)] overflow-y-auto p-0 sm:max-w-4xl"
        // Radix would focus the close button rendered before the name field.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          nameInputRef.current?.focus();
          if (props.mode === "edit") nameInputRef.current?.select();
        }}
        showCloseButton={false}
      >
        <ViewChangeRequestForm {...props} nameInputRef={nameInputRef} />
      </DialogContent>
    </Dialog>
  );
}

function ViewChangeRequestForm({
  base,
  mode,
  nameInputRef,
  onCancel,
  onCreateView,
  onSubmitted,
  onUpdateView,
  view,
}: ViewChangeRequestFormProps & { nameInputRef: RefObject<HTMLInputElement | null> }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const resolveIString = useIString();
  // Cover candidates: any column that holds files (a drive column's files count too).
  const attachmentFields = base.fields.filter((field) => isCoverFieldType(field.type));
  const selectFields = base.fields.filter((field) => field.type === "select");
  const dateFields = base.fields.filter(
    (field) =>
      field.type === "date" || field.type === "created_time" || field.type === "updated_time",
  );
  const [name, setName] = useState(view?.name ?? "");
  const [slug, setSlug] = useState(view?.slug ?? "");
  const [description, setDescription] = useState(view?.description ?? "");
  const [editBaseline] = useState(view);
  const [viewConfigDraft, setViewConfigDraft] = useState<ViewConfigVO>(
    view?.config ?? { filters: [], sorts: [] },
  );
  const [viewType, setViewType] = useState<ViewType>(view?.type ?? "table");
  // "" means auto (first attachment field); "__none__" means explicitly no cover.
  const [coverFieldSlug, setCoverFieldSlug] = useState<string>(
    view?.config.coverFieldSlug === null ? "__none__" : (view?.config.coverFieldSlug ?? ""),
  );
  const [coverFit, setCoverFit] = useState<GalleryCoverFit>(view?.config.coverFit ?? "cover");
  const [cardSize, setCardSize] = useState<GalleryCardSize>(view?.config.cardSize ?? "medium");
  const [showFieldLabelsSetting, setShowFieldLabels] = useState<boolean | undefined>(
    view?.config.showFieldLabels,
  );
  // Resolve an omitted setting against the selected type, including while a new
  // view switches from table to kanban. Preserve an explicit user preference.
  const showFieldLabels = showFieldLabelsSetting ?? viewType === "kanban";
  // "" means auto (first field of the right type).
  const [stackByFieldSlug, setStackByFieldSlug] = useState<string>(
    view?.config.stackByFieldSlug ?? "",
  );
  const [dateFieldSlug, setDateFieldSlug] = useState<string>(view?.config.dateFieldSlug ?? "");
  const [startFieldSlug, setStartFieldSlug] = useState<string>(view?.config.startFieldSlug ?? "");
  const [endFieldSlug, setEndFieldSlug] = useState<string>(view?.config.endFieldSlug ?? "");
  const [ganttScale, setGanttScale] = useState<GanttScale>(view?.config.ganttScale ?? "month");
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  if (mode === "edit" && !view) {
    return null;
  }

  const submit = async (options?: ViewSubmitOptions) => {
    const trimmedName = name.trim();
    const trimmedSlug = toSlug(slug);
    if (!trimmedName) {
      setFormError(messages.base.viewNameRequired);
      return;
    }
    if (mode === "create" && !trimmedSlug) {
      setFormError(messages.base.viewSlugRequired);
      return;
    }
    const nextConfig = canonicalizeViewFieldConfig(
      {
        ...viewConfigDraft,
        // Both card views can opt into an attachment cover. Boards deliberately
        // treat the gallery's automatic setting as no cover.
        ...(viewType === "gallery" || viewType === "kanban"
          ? {
              coverFieldSlug:
                coverFieldSlug === "__none__" || (viewType === "kanban" && coverFieldSlug === "")
                  ? null
                  : coverFieldSlug === ""
                    ? mode === "edit"
                      ? ""
                      : undefined
                    : coverFieldSlug,
              coverFit,
              ...(viewType === "gallery" ? { cardSize } : {}),
            }
          : {}),
        ...(viewType === "gallery" || viewType === "kanban" ? { showFieldLabels } : {}),
        // Kanban / calendar config — "" means auto-pick the first field of the type.
        ...(viewType === "kanban"
          ? {
              stackByFieldSlug:
                stackByFieldSlug === "" ? (mode === "edit" ? null : undefined) : stackByFieldSlug,
            }
          : {}),
        ...(viewType === "calendar"
          ? {
              dateFieldSlug:
                dateFieldSlug === "" ? (mode === "edit" ? null : undefined) : dateFieldSlug,
            }
          : {}),
        ...(viewType === "gantt"
          ? {
              startFieldSlug:
                startFieldSlug === "" ? (mode === "edit" ? null : undefined) : startFieldSlug,
              endFieldSlug:
                endFieldSlug === "" ? (mode === "edit" ? null : undefined) : endFieldSlug,
              ganttScale,
            }
          : {}),
      },
      base.fields,
    );

    setIsSaving(true);
    setFormError(null);
    try {
      if (mode === "create") {
        await onCreateView(
          base,
          {
            config: nextConfig,
            description: description.trim(),
            name: trimmedName,
            slug: trimmedSlug,
            type: viewType,
          },
          options,
        );
      } else if (view && editBaseline) {
        await onUpdateView(
          view,
          getViewUpdatePayload(editBaseline, {
            config: nextConfig,
            description: description.trim(),
            name: trimmedName,
            type: viewType,
          }),
          options,
        );
      }
      onSubmitted();
    } catch (error) {
      setFormError(presentCoreError(messages, locale, error, messages.base.failedSubmitView));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="px-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DialogTitle>
          {mode === "create" ? messages.base.newViewTitle : messages.base.editViewTitle}
        </DialogTitle>
        <button
          aria-label={messages.base.closeViewForm}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={onCancel}
          type="button"
        >
          <X size={14} />
        </button>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
        <label className="block">
          <span className="text-muted-foreground text-xs">{messages.common.name}</span>
          <input
            className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
            onChange={(event) => {
              setName(event.target.value);
              if (mode === "create" && !slug) {
                setSlug(toSlug(event.target.value));
              }
            }}
            ref={nameInputRef}
            value={name}
          />
        </label>
        <label className="block">
          <span className="text-muted-foreground text-xs">{messages.common.slug}</span>
          <input
            className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 font-mono text-sm outline-none transition-colors focus:border-primary disabled:bg-muted/40 disabled:text-muted-foreground"
            disabled={mode === "edit"}
            onChange={(event) => setSlug(toSlugInput(event.target.value))}
            value={slug}
          />
        </label>
        <label className="block md:col-span-2">
          <span className="text-muted-foreground text-xs">{messages.common.description}</span>
          <textarea
            className="mt-1 min-h-16 w-full resize-y rounded-md border border-border/70 bg-card px-2.5 py-2 text-sm outline-none transition-colors focus:border-primary"
            onChange={(event) => setDescription(event.target.value)}
            value={description}
          />
        </label>
      </div>

      <div className="mt-3">
        <span className="text-muted-foreground text-xs">{messages.base.viewType}</span>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {(
            [
              {
                icon: <Table2 size={14} />,
                label: messages.base.viewTypeTable,
                value: "table",
              },
              {
                icon: <LayoutGrid size={14} />,
                label: messages.base.viewTypeGallery,
                value: "gallery",
              },
              {
                icon: <Columns3 size={14} />,
                label: messages.base.viewTypeKanban,
                value: "kanban",
              },
              {
                icon: <CalendarDays size={14} />,
                label: messages.base.viewTypeCalendar,
                value: "calendar",
              },
              {
                icon: <GanttChart size={14} />,
                label: messages.base.viewTypeGantt,
                value: "gantt",
              },
            ] as const
          ).map((option) => (
            <button
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 font-medium text-xs transition-colors ${
                viewType === option.value
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border/70 bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
              key={option.value}
              onClick={() => setViewType(option.value)}
              type="button"
            >
              {option.icon}
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {viewType === "gallery" || viewType === "kanban" ? (
        <div
          className={`mt-3 grid gap-3 rounded-md border border-border/50 bg-muted/15 p-3 ${viewType === "gallery" ? "md:grid-cols-3" : "md:grid-cols-2"}`}
        >
          <label className="block">
            <span className="text-muted-foreground text-xs">{messages.base.coverField}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setCoverFieldSlug(event.target.value)}
              value={viewType === "kanban" && coverFieldSlug === "" ? "__none__" : coverFieldSlug}
            >
              {viewType === "gallery" ? (
                <option value="">{messages.base.coverFieldAuto}</option>
              ) : null}
              {attachmentFields.map((field) => (
                <option key={field.id} value={field.slug}>
                  {resolveIString(field.name)}
                </option>
              ))}
              <option value="__none__">{messages.base.coverFieldNone}</option>
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground text-xs">{messages.base.coverFit}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setCoverFit(event.target.value as GalleryCoverFit)}
              value={coverFit}
            >
              <option value="cover">{messages.base.coverFitCrop}</option>
              <option value="fit">{messages.base.coverFitFit}</option>
            </select>
          </label>
          {viewType === "gallery" ? (
            <label className="block">
              <span className="text-muted-foreground text-xs">{messages.base.cardSize}</span>
              <select
                className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
                onChange={(event) => setCardSize(event.target.value as GalleryCardSize)}
                value={cardSize}
              >
                <option value="small">{messages.base.cardSizeSmall}</option>
                <option value="medium">{messages.base.cardSizeMedium}</option>
                <option value="large">{messages.base.cardSizeLarge}</option>
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      {viewType === "kanban" ? (
        <div className="mt-3 rounded-md border border-border/50 bg-muted/15 p-3">
          <label className="block md:max-w-xs">
            <span className="text-muted-foreground text-xs">{messages.base.stackByField}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setStackByFieldSlug(event.target.value)}
              value={stackByFieldSlug}
            >
              <option value="">{messages.base.stackByFieldAuto}</option>
              {selectFields.map((field) => (
                <option key={field.id} value={field.slug}>
                  {resolveIString(field.name)}
                </option>
              ))}
            </select>
          </label>
          {selectFields.length === 0 ? (
            <div className="mt-2 text-review-strong text-xs">{messages.base.kanbanNoSelect}</div>
          ) : null}
        </div>
      ) : null}

      {viewType === "gallery" || viewType === "kanban" ? (
        <label className="mt-3 inline-flex items-center gap-2 text-muted-foreground text-sm">
          <input
            checked={showFieldLabels}
            onChange={(event) => setShowFieldLabels(event.target.checked)}
            type="checkbox"
          />
          {messages.base.showFieldLabels}
        </label>
      ) : null}

      {viewType === "calendar" ? (
        <div className="mt-3 rounded-md border border-border/50 bg-muted/15 p-3">
          <label className="block md:max-w-xs">
            <span className="text-muted-foreground text-xs">{messages.base.dateField}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setDateFieldSlug(event.target.value)}
              value={dateFieldSlug}
            >
              <option value="">{messages.base.dateFieldAuto}</option>
              {dateFields.map((field) => (
                <option key={field.id} value={field.slug}>
                  {resolveIString(field.name)}
                </option>
              ))}
            </select>
          </label>
          {dateFields.length === 0 ? (
            <div className="mt-2 text-review-strong text-xs">{messages.base.calendarNoDate}</div>
          ) : null}
        </div>
      ) : null}

      {viewType === "gantt" ? (
        <div className="mt-3 grid gap-3 rounded-md border border-border/50 bg-muted/15 p-3 md:grid-cols-3">
          <label className="block">
            <span className="text-muted-foreground text-xs">{messages.base.ganttStartField}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setStartFieldSlug(event.target.value)}
              value={startFieldSlug}
            >
              <option value="">{messages.base.dateFieldAuto}</option>
              {dateFields.map((field) => (
                <option key={field.id} value={field.slug}>
                  {resolveIString(field.name)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground text-xs">{messages.base.ganttEndField}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setEndFieldSlug(event.target.value)}
              value={endFieldSlug}
            >
              <option value="">{messages.base.dateFieldAuto}</option>
              {dateFields.map((field) => (
                <option key={field.id} value={field.slug}>
                  {resolveIString(field.name)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-muted-foreground text-xs">{messages.base.ganttScale}</span>
            <select
              className="mt-1 h-8 w-full rounded-md border border-border/70 bg-card px-2.5 text-sm outline-none transition-colors focus:border-primary"
              onChange={(event) => setGanttScale(event.target.value as GanttScale)}
              value={ganttScale}
            >
              <option value="week">{messages.base.ganttWeek}</option>
              <option value="month">{messages.base.ganttMonth}</option>
            </select>
          </label>
          {dateFields.length < 2 ? (
            <div className="mt-1 text-review-strong text-xs md:col-span-3">
              {messages.base.ganttNoDates}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 border border-border/60">
        <ViewFieldsEditor
          config={viewConfigDraft}
          fields={base.fields}
          onChange={setViewConfigDraft}
          testId={mode === "edit" ? "edit-view-shared-fields" : "new-view-shared-fields"}
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-border/50 border-t pt-3">
        {formError ? <div className="text-rejected-strong text-sm">{formError}</div> : <div />}
        <div className="flex items-center gap-2">
          <button
            className="rounded-md border border-border/70 bg-card px-3 py-1.5 font-medium text-xs transition-colors hover:bg-accent"
            onClick={onCancel}
            type="button"
          >
            {messages.common.cancel}
          </button>
          <SplitSubmitButton
            changeRequestAction={{
              label:
                mode === "create" ? messages.base.addViewRequest : messages.base.updateViewRequest,
              loadingLabel: messages.common.submitting,
              onSubmit: () => submit(),
              isLoading: isSaving,
            }}
            disabled={isSaving}
            hint={messages.common.mergeImmediatelyHint}
            immediateAction={{
              label: mode === "create" ? messages.base.addViewNow : messages.base.updateViewNow,
              loadingLabel: messages.recordView.merging,
              onSubmit: () => submit({ mergeImmediately: true }),
              isLoading: isSaving,
            }}
          />
        </div>
      </div>
    </div>
  );
}

interface RecordTableCellProps {
  /**
   * In-cell editing controller. Absent/null (read-only viewers, archived rows,
   * hosts without a cell write) renders the cell exactly as it always was.
   */
  grid?: BaseGridEditingContextValue | null;
  client: BusabaseDashboardApiClient;
  onOpenRecord?: (record: RecordVO) => void;
  currentRecordHref: string;
  field: BaseFieldVO;
  hasSelectionColumn: boolean;
  index: number;
  onUploadAttachment?: FieldFileUploader;
  record: RecordVO;
  records: RecordVO[];
  rowHeight: number;
}

function RecordTableCell(props: RecordTableCellProps) {
  const { field, grid, index, record } = props;
  const messages = useCoreI18n();
  const stickyClassName =
    index === 0
      ? `${baseTableStickyClassName} ${leadingColumnsOffset(props.hasSelectionColumn)}`
      : "";
  // Read-only grid (no editing, or an archived row): exactly the cell it always was.
  if (!grid) {
    return (
      <div
        className={`flex min-w-0 items-center overflow-hidden px-2 ${stickyClassName}`}
        data-cell-field={field.slug}
        data-cell-record={record.id}
        role="gridcell"
        tabIndex={-1}
      >
        {index === 0 && props.onOpenRecord ? (
          <RecordExpandButton onOpenRecord={props.onOpenRecord} record={record} />
        ) : null}
        <RecordTableCellContent {...props} />
      </div>
    );
  }
  const key = gridCellKey(record.id, field.slug);
  const editorKind = getInlineCellEditorKind(field);
  const editable = grid.isEditableCell(record, field);
  const active = grid.active?.recordId === record.id && grid.active.fieldSlug === field.slug;
  const editing =
    editable && grid.editing?.recordId === record.id && grid.editing.fieldSlug === field.slug;
  const status = grid.getCellStatus(record, field);
  const value = grid.getDisplayValue(record, field);
  return (
    <div
      aria-colindex={index + 1 + Number(props.hasSelectionColumn)}
      aria-readonly={!editable}
      className={`group/cell flex min-w-0 items-center gap-1 px-2 outline-none ${editing ? "z-20 overflow-visible" : "overflow-hidden"} ${stickyClassName} ${
        active
          ? `ring-2 ring-inset ${status.error ? "ring-destructive" : "ring-primary"}`
          : status.error
            ? "ring-1 ring-inset ring-destructive/60"
            : ""
      } ${editable ? "cursor-default select-none" : ""}`}
      data-cell-field={field.slug}
      data-cell-record={record.id}
      data-grid-cell={key}
      data-inline-editable={editable ? "true" : undefined}
      onClick={
        editable &&
        (editorKind === "member" ||
          editorKind === "appUser" ||
          editorKind === "attachment" ||
          editorKind === "multiselect" ||
          editorKind === "textarea")
          ? (event) => {
              if (!event.currentTarget.contains(event.target as Node)) return;
              if ((event.target as HTMLElement).closest("[data-inline-cell-editor]")) return;
              if (
                editorKind === "attachment" &&
                (event.target as HTMLElement).closest("a[href], button, input")
              )
                return;
              if (
                editorKind === "member" ||
                editorKind === "appUser" ||
                editorKind === "multiselect" ||
                editorKind === "textarea"
              )
                grid.startEditing(record, field);
              else grid.activate({ recordId: record.id, fieldSlug: field.slug });
            }
          : undefined
      }
      onDoubleClick={
        editable && editorKind !== "checkbox" && editorKind !== "relation"
          ? (event) => {
              // Portal events follow the React tree, but belong to the dialog, not this cell.
              if (!event.currentTarget.contains(event.target as Node)) return;
              if ((event.target as HTMLElement).closest("a[href], [data-inline-cell-editor]")) {
                return;
              }
              grid.startEditing(record, field);
            }
          : undefined
      }
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        grid.activate({ recordId: record.id, fieldSlug: field.slug }, event.currentTarget);
      }}
      role="gridcell"
      tabIndex={grid.tabStopKey === key ? 0 : -1}
    >
      {index === 0 && props.onOpenRecord ? (
        <RecordExpandButton onOpenRecord={props.onOpenRecord} record={record} />
      ) : null}
      {editing ? (
        <InlineCellEditor
          client={props.client}
          field={field}
          grid={grid}
          onUploadAttachment={props.onUploadAttachment}
          relationRecords={props.records}
          record={record}
          rowHeight={props.rowHeight}
        />
      ) : editable && field.type === "relation" ? (
        <>
          {/* One "+" per row turned the whole column into a stripe of buttons. It keeps
              its slot at the end of the cell (so showing it never shifts the chips) but
              is transparent until the row is hovered, the cell holds focus, or the cell
              is active. Transparent, not sr-only: it must stay a visible, clickable
              target for keyboard users and for automation driving the grid. */}
          <RelationFieldAddButton
            aria-label={messages.base.addRelation}
            className={`order-last ml-auto bg-muted/70 ${
              active
                ? ""
                : "opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within/cell:opacity-100 group-hover:opacity-100"
            }`}
            disabled={!field.options.targetBaseId}
            onClick={() => grid.startEditing(record, field)}
            // Focusing the button activates (and scrolls) the cell on mousedown, which
            // moves the button out from under the pointer before mouseup, so the click
            // never lands and the picker does not open. Opening on click alone keeps
            // the first click working; keyboard focus still activates the cell as before.
            onMouseDown={(event) => event.preventDefault()}
            title={messages.base.addRelation}
          />
          {getRelationRecordIds(value).length > 0 ? (
            <RecordTableCellContent
              {...props}
              record={{
                ...record,
                headCommit: {
                  ...record.headCommit,
                  payload: { ...record.headCommit.payload, [field.slug]: value },
                },
              }}
            />
          ) : null}
        </>
      ) : editable && field.type === "attachment" ? (
        <>
          {active ? (
            <InlineAttachmentUploadButton
              field={field}
              grid={grid}
              onUploadAttachment={props.onUploadAttachment}
              record={record}
            />
          ) : null}
          {getAttachmentRefs(value).length > 0 ? (
            <AttachmentValuePreview
              presentation="grid"
              rowHeight={props.rowHeight}
              thumbnailOnly
              value={value}
            />
          ) : null}
        </>
      ) : editable ? (
        editorKind === "member" ? (
          <InlineMemberCellValue client={props.client} users={record.fieldUsers} value={value} />
        ) : (
          <>
            <InlineEditableCellValue
              active={active}
              field={field}
              index={index}
              onToggle={() => grid.toggleCheckbox(record, field)}
              value={value}
              rowHeight={props.rowHeight}
              recordHref={props.currentRecordHref}
              onOpenRecord={props.onOpenRecord ? () => props.onOpenRecord?.(record) : undefined}
            />
            {editorKind === "select" && !field.required && typeof value === "string" && value ? (
              <button
                aria-label={fmt(messages.base.removeChoice, {
                  name: getFieldChipEntries(field, value)[0]?.label ?? value,
                })}
                // Same rule as the relation "+": no per-row control stripe at rest.
                className={`grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent focus-visible:outline-primary ${
                  active
                    ? ""
                    : "opacity-0 transition-opacity focus-visible:opacity-100 group-focus-within/cell:opacity-100 group-hover:opacity-100"
                }`}
                onClick={(event) => {
                  event.stopPropagation();
                  grid.startEditing(record, field);
                  grid.commit(record, field, "", "stay");
                }}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            ) : null}
          </>
        )
      ) : (
        <RecordTableCellContent {...props} />
      )}
      {editing ? null : <InlineCellStatusBadge field={field} status={status} />}
    </div>
  );
}

function InlineAttachmentUploadButton({
  field,
  grid,
  onUploadAttachment,
  record,
}: {
  field: BaseFieldVO;
  grid: BaseGridEditingContextValue;
  onUploadAttachment?: FieldFileUploader;
  record: RecordVO;
}) {
  const resolveIString = useIString();
  const inputRef = useRef<HTMLInputElement>(null);
  const upload = useFieldFileUpload(field, onUploadAttachment);

  const handleFiles = (files: readonly File[]) => {
    void upload.upload(files, (uploaded) => {
      const existing = getAttachmentRefs(grid.getDisplayValue(record, field));
      const next = upload.merge(existing, uploaded, (current, added) => [...current, ...added]);
      grid.commit(record, field, next, "stay");
    });
  };

  return (
    <div className="relative shrink-0">
      <button
        aria-label={upload.label}
        className="inline-flex size-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        data-inline-attachment-upload
        disabled={upload.isUploading || !upload.canUpload}
        onClick={(event) => {
          event.stopPropagation();
          inputRef.current?.click();
        }}
        title={upload.label}
        type="button"
      >
        {upload.isUploading ? (
          <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
        ) : (
          <Paperclip aria-hidden className="size-3.5" />
        )}
      </button>
      <input
        accept={upload.accept}
        aria-label={resolveIString(field.name)}
        className="sr-only"
        disabled={upload.isUploading || !upload.canUpload}
        multiple={upload.multiple}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          handleFiles(files);
        }}
        ref={inputRef}
        type="file"
      />
      {upload.uploadError ? (
        <span
          className="absolute top-full left-0 z-30 mt-1 max-w-64 rounded border border-destructive/30 bg-background px-2 py-1 text-destructive text-xs shadow-sm"
          role="alert"
        >
          {upload.uploadError}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The detail dialog shares the primary field cell, with the action preceding
 * the value so the row reads as one coherent cell.
 */
function RecordExpandButton({
  onOpenRecord,
  record,
}: {
  onOpenRecord: (record: RecordVO) => void;
  record: RecordVO;
}) {
  const messages = useCoreI18n();
  const label = `${messages.common.open}: ${getRecordTitle(record, messages)}`;
  return (
    <button
      aria-label={label}
      className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
      data-expand-record={record.id}
      onClick={(event) => {
        event.stopPropagation();
        onOpenRecord(record);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      title={label}
      type="button"
    >
      <Maximize2 aria-hidden size={14} />
    </button>
  );
}

function RecordTableCellContent({
  currentRecordHref,
  onOpenRecord,
  field,
  index,
  record,
  records,
  rowHeight,
}: RecordTableCellProps) {
  const messages = useCoreI18n();
  const resolveIString = useIString();
  const locale = useCoreLocale();
  const currentSearch = useSearch();
  const sourceViewSlug = useSourceViewSlug();
  const rawValue = record.headCommit.payload[field.slug];
  const chips = getFieldChipEntries(field, rawValue);
  const kind = fieldDisplayKind(field.type);
  const highlight = useRecordFindHighlighter(field);
  // Only this record's existing preview links open the dialog. Field-specific
  // actions (URLs, relations, attachments and lookup sources) keep their targets.
  const openRecord = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      !onOpenRecord ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (event.currentTarget.target && event.currentTarget.target !== "_self")
    ) {
      return;
    }
    event.preventDefault();
    onOpenRecord(record);
  };
  const overflowLink = (hidden: number) => (
    <Link
      aria-label={`${messages.operation.viewFullContent}: ${hidden}`}
      className="inline-flex h-6 max-w-full items-center rounded bg-muted px-2 text-muted-foreground text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      href={currentRecordHref}
      onClick={openRecord}
      title={messages.operation.viewFullContent}
    >
      +{hidden}
    </Link>
  );

  // Every field type shares one affordance for a value the list left out, before
  // any renderer can mistake the marker for an id, a label or an empty value.
  const computedLookup = field.type === "lookup" ? record.computedFields?.[field.slug] : undefined;
  const omittedWhiteboardPreview =
    kind === "whiteboard" ? getOmittedWhiteboardPreview(rawValue) : null;
  if (
    !omittedWhiteboardPreview &&
    isListPayloadOmitted(computedLookup ? computedLookup.value : rawValue)
  ) {
    return (
      <Link
        className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground"
        href={currentRecordHref}
        onClick={openRecord}
        title={messages.operation.viewFullContent}
        data-table-preview-bounded="true"
      >
        {index === 0 ? (
          <span className="h-4 w-4 shrink-0 rounded border border-border/70 bg-muted/40" />
        ) : null}
        <span
          className={`${index === 0 ? "" : "ml-auto"} shrink-0 text-[10px] text-muted-foreground no-underline`}
        >
          {messages.operation.viewFullContent}
        </span>
      </Link>
    );
  }

  if (field.type === "lookup") {
    return (
      <LookupFieldValue
        computed={computedLookup}
        field={field}
        fieldUsers={record.fieldUsers}
        presentation="grid"
        records={records}
        value={rawValue}
        rowHeight={rowHeight}
      />
    );
  }

  if (field.type === "formula") {
    return (
      <Link className="block min-w-0 py-1" href={currentRecordHref} onClick={openRecord}>
        <GridCellText rowHeight={rowHeight} scalar={typeof rawValue !== "string"}>
          <FormulaValue
            field={field}
            value={rawValue}
            record={record}
            maxChars={TABLE_CELL_PREVIEW_MAX_CHARS}
          />
        </GridCellText>
      </Link>
    );
  }

  if (kind === "checkbox") {
    const checked = rawValue === true || rawValue === "true";
    return (
      <Link
        className={`flex min-w-0 items-center py-1 ${index === 0 ? "" : "text-muted-foreground"}`}
        href={currentRecordHref}
        onClick={openRecord}
        title={checked ? messages.common.yes : messages.common.no}
      >
        <span
          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
            checked
              ? "border-primary/30 bg-primary/10 text-primary"
              : "border-border/70 bg-muted/30 text-muted-foreground"
          }`}
        >
          {checked ? <Check size={12} /> : null}
        </span>
      </Link>
    );
  }

  if (kind === "appUser") {
    return (
      <div className="flex min-w-0 items-center py-1">
        <AppUserFieldValue field={field} value={rawValue} />
      </div>
    );
  }

  if (kind === "member") {
    const ids = getMemberIds(rawValue);
    if (ids.length === 0) {
      return (
        <Link
          className="min-w-0 text-muted-foreground"
          href={currentRecordHref}
          onClick={openRecord}
        >
          -
        </Link>
      );
    }
    return (
      <GridCellCollection
        rowHeight={rowHeight}
        renderOverflow={overflowLink}
        items={ids.map((id) => {
          const user = record.fieldUsers?.[id];
          const label = formatMemberChipLabel(user, id, messages);
          const former = isFormerMember(user);
          return {
            key: id,
            label,
            extraWidth: 40,
            content: (
              <Link
                className={`inline-flex h-6 min-w-0 items-center gap-1 rounded-full border bg-card px-1 text-xs ${former ? FORMER_MEMBER_CHIP_CLASS : ""}`}
                data-former-member={former ? "true" : undefined}
                data-member-id={id}
                href={currentRecordHref}
                onClick={openRecord}
                title={[label, user?.email, former ? messages.base.formerMember : null]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <UserAvatar
                  className={`size-4 ${former ? "grayscale" : ""}`}
                  fallbackId={id}
                  user={user}
                />
                <span className="truncate">{label}</span>
              </Link>
            ),
          };
        })}
      />
    );
  }

  if (field.type === "multiselect" && chips.length > 0) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            aria-label={`${resolveIString(field.name)}: ${chips.map((chip) => chip.label).join(", ")}`}
            aria-haspopup="dialog"
            type="button"
            className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden [&>span]:shrink-0 [&>span]:rounded-full"
          >
            {chips.map((chip, index) => (
              <GridMultiselectBadge
                chip={chip}
                highlight={highlight}
                key={`${chip.label}:${index}`}
              />
            ))}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-80 max-w-[calc(100vw-1rem)]"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex flex-wrap gap-1.5 [&>span]:rounded-full">
            {chips.map((chip, index) => (
              <GridMultiselectBadge chip={chip} key={`${chip.label}:${index}`} />
            ))}
          </div>
        </PopoverContent>
      </Popover>
    );
  }

  if (chips.length > 0) {
    return (
      <GridCellCollection
        rowHeight={rowHeight}
        renderOverflow={overflowLink}
        items={chips.map((chip, chipIndex) => ({
          key: `${chip.label}:${chipIndex}`,
          label: chip.label,
          content: (
            <Link
              className="min-w-0"
              href={currentRecordHref}
              onClick={openRecord}
              title={chip.label}
            >
              <FieldBadge chip={chip} highlight={highlight} />
            </Link>
          ),
        }))}
      />
    );
  }

  if (kind === "skill") {
    return <SkillCellValue field={field} offerStart record={record} value={rawValue} />;
  }

  if (isFileFieldType(field.type)) {
    return <AttachmentValuePreview presentation="grid" rowHeight={rowHeight} value={rawValue} />;
  }

  if (kind === "whiteboard") {
    const previewSvg = omittedWhiteboardPreview ?? parseWhiteboardFieldValue(rawValue).previewSvg;
    if (!previewSvg) {
      return (
        <div className="min-w-0 truncate py-1 text-muted-foreground text-sm" title="-">
          -
        </div>
      );
    }
    return (
      <Link
        className="flex min-w-0 items-center py-1"
        href={currentRecordHref}
        onClick={openRecord}
        title={fieldLabel(field.type)}
      >
        <span
          className="block max-w-full shrink-0"
          style={{ height: rowHeight - 8, width: Math.min(220, (rowHeight - 8) * 1.75) }}
        >
          <WhiteboardThumbnail
            className="h-full w-full [&_svg]:h-full [&_svg]:w-full [&_svg]:object-contain"
            previewSvg={previewSvg}
          />
        </span>
      </Link>
    );
  }

  if (kind === "relation") {
    const relationIds = getRelationRecordIds(rawValue);
    if (relationIds.length === 0) {
      return (
        <div className="min-w-0 truncate py-1 text-muted-foreground text-sm" title="-">
          -
        </div>
      );
    }

    return (
      <GridCellCollection
        rowHeight={rowHeight}
        renderOverflow={overflowLink}
        items={relationIds.map((recordId) => {
          const linkedRecord = records.find((item) => item.id === recordId);
          const label = linkedRecord
            ? getRecordTitle(linkedRecord, messages)
            : shortIdentifier(recordId);
          const chipClassName = "max-w-full truncate rounded-md bg-muted/70 px-2 py-0.5 text-xs";
          return {
            key: recordId,
            label,
            content: linkedRecord ? (
              <Link
                className={`${chipClassName} text-primary transition-colors hover:bg-primary/10 hover:underline`}
                href={mergeSearchIntoHref(
                  withSourceView(
                    `/base/${linkedRecord.base.slug}/${linkedRecord.id}`,
                    linkedRecord.base.id === record.base.id ? sourceViewSlug : null,
                  ),
                  currentSearch,
                )}
                key={recordId}
                title={label}
              >
                {label}
              </Link>
            ) : (
              <span
                className={`${chipClassName} text-muted-foreground`}
                key={recordId}
                title={recordId}
              >
                {label}
              </span>
            ),
          };
        })}
      />
    );
  }

  if (kind === "link") {
    const preview = buildGridCellText(rawValue);
    // Long signed URLs stay clickable: only the displayed text is bounded.
    if (
      typeof rawValue === "string" ? rawValue.length > TABLE_CELL_LINK_MAX_CHARS : preview.truncated
    ) {
      return (
        <Link
          className="flex min-w-0 items-center py-1 text-muted-foreground"
          href={currentRecordHref}
          onClick={openRecord}
          title={messages.operation.viewFullContent}
          data-table-preview-bounded="true"
        >
          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground no-underline">
            {messages.operation.viewFullContent}
          </span>
        </Link>
      );
    }
    const value = fieldValueToString(rawValue).trim();
    if (!value) {
      return (
        <Link
          className="flex min-w-0 items-center py-1 text-muted-foreground"
          href={currentRecordHref}
          onClick={openRecord}
          title="-"
        >
          -
        </Link>
      );
    }
    const prefix = fieldLinkPrefix(field.type);
    const external = prefix === "";
    return (
      <a
        className="flex min-w-0 items-center gap-1.5 py-1 text-primary underline-offset-2 hover:underline"
        href={`${prefix}${value}`}
        rel={external ? "noreferrer" : undefined}
        target={external ? "_blank" : undefined}
        title={preview.text}
      >
        <GridCellText rowHeight={rowHeight}>{highlight(preview.text)}</GridCellText>
        {external ? <ExternalLink className="shrink-0" size={12} /> : null}
      </a>
    );
  }

  if (["markdown", "code", "json", "yaml"].includes(field.type)) {
    const preview = buildGridCellText(rawValue);
    const showOpenRecord = preview.truncated;
    const summary = preview.text;
    if (!summary && !showOpenRecord) {
      return (
        <Link
          className="flex min-w-0 items-center py-1 text-muted-foreground"
          href={currentRecordHref}
          onClick={openRecord}
          title="-"
        >
          -
        </Link>
      );
    }
    return (
      <Link
        className={`flex min-w-0 items-center py-1 underline-offset-2 hover:underline ${
          field.type === "markdown"
            ? "text-muted-foreground"
            : "font-mono text-muted-foreground text-xs"
        }`}
        href={currentRecordHref}
        onClick={openRecord}
        title={
          preview.truncated
            ? `${summary ? `${summary} - ` : ""}${messages.operation.viewFullContent}`
            : summary
        }
        data-table-preview-bounded={showOpenRecord ? "true" : undefined}
      >
        <GridCellText rowHeight={rowHeight}>{summary}</GridCellText>
        {showOpenRecord ? (
          <span className="ml-2 shrink-0 text-[10px] text-muted-foreground no-underline">
            {messages.operation.viewFullContent}
          </span>
        ) : null}
      </Link>
    );
  }

  if (kind === "embed") {
    const preview = resolveEmbedPreview(rawValue, field);
    if (!preview) {
      return (
        <Link
          className="flex min-w-0 items-center py-1 text-muted-foreground"
          href={currentRecordHref}
          onClick={openRecord}
          title="-"
        >
          -
        </Link>
      );
    }
    return (
      <Link
        className={`flex min-w-0 items-center gap-2 ${
          index === 0 ? "font-medium text-foreground" : "text-muted-foreground"
        }`}
        href={currentRecordHref}
        onClick={openRecord}
        title={preview.sourceUrl}
      >
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded border bg-muted/35 text-muted-foreground">
          <PlaySquare size={14} />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium text-foreground text-xs">
            {preview.label}
          </span>
          <span
            className={`${rowHeight <= 32 ? "hidden" : "block"} truncate text-muted-foreground text-[11px]`}
          >
            {preview.hostname}
          </span>
        </span>
        <ExternalLink className="ml-auto shrink-0 text-muted-foreground" size={12} />
      </Link>
    );
  }

  if (field.type === "date" && parseDateFieldValue(rawValue)) {
    return (
      <Link
        className={`flex min-w-0 items-center gap-2 py-1 underline-offset-2 hover:underline ${
          index === 0 ? "font-medium text-foreground" : "text-muted-foreground"
        }`}
        href={currentRecordHref}
        onClick={openRecord}
      >
        <DateFieldValue options={getDateFieldOptions(field.options)} value={rawValue} />
      </Link>
    );
  }

  const preview = buildGridCellText(rawValue);
  const showOpenRecord = preview.truncated;
  // Format the bounded slice, not the raw value, so a long HTML field still
  // previews as text. Its cut-off trailing tag has no `>` for the stripper.
  const formattedValue =
    GRID_FIELD_PRESENTATION[field.type] === "text" && field.type !== "html"
      ? preview.text
      : getFieldPreviewText(
          field,
          !preview.truncated
            ? rawValue
            : field.type === "html"
              ? preview.text.replace(/<[^>]*$/, "")
              : preview.text,
          messages,
          locale,
        );
  const value =
    formattedValue.length > TABLE_CELL_PREVIEW_MAX_CHARS
      ? buildTableCellPreview(formattedValue).text
      : formattedValue;

  if (field.type === "longtext" && !isListPayloadOmitted(rawValue)) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            aria-label={`${resolveIString(field.name)}: ${value || "-"}`}
            aria-haspopup="dialog"
            className="flex h-full min-w-0 flex-1 items-center text-left"
            type="button"
          >
            <GridCellText rowHeight={rowHeight}>{value ? highlight(value) : "-"}</GridCellText>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          sideOffset={-rowHeight}
          className="w-[var(--radix-popover-trigger-width)] min-w-0 max-w-[calc(100vw-1rem)] p-2"
          onClick={(event) => event.stopPropagation()}
        >
          <div
            aria-label={resolveIString(field.name)}
            role="region"
            className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-sm [scrollbar-color:var(--muted-foreground)_var(--background)] [scrollbar-width:thin]"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll the text.
            tabIndex={0}
          >
            {typeof rawValue === "string" ? rawValue : ""}
          </div>
        </PopoverContent>
      </Popover>
    );
  }

  // Plain primary values match the editable grid; record expansion remains a
  // separate action instead of making the field value look like a hyperlink.
  if (index === 0) {
    return (
      <span className="flex min-w-0 items-center gap-2" title={value}>
        <GridCellText
          className="font-medium text-foreground"
          rowHeight={rowHeight}
          scalar={GRID_FIELD_PRESENTATION[field.type] === "scalar"}
        >
          {value ? highlight(value) : "-"}
        </GridCellText>
        {showOpenRecord ? (
          onOpenRecord ? (
            <button
              className="shrink-0 text-[10px] text-muted-foreground hover:underline"
              data-table-preview-bounded="true"
              onClick={(event) => {
                event.stopPropagation();
                onOpenRecord(record);
              }}
              type="button"
            >
              {messages.operation.viewFullContent}
            </button>
          ) : (
            <Link
              className="shrink-0 text-[10px] text-muted-foreground hover:underline"
              data-table-preview-bounded="true"
              href={currentRecordHref}
            >
              {messages.operation.viewFullContent}
            </Link>
          )
        ) : null}
      </span>
    );
  }

  return (
    <Link
      className="flex min-w-0 items-center gap-2 py-1 text-muted-foreground underline-offset-2 hover:underline"
      href={currentRecordHref}
      onClick={openRecord}
      title={
        preview.truncated
          ? `${value ? `${value} - ` : ""}${messages.operation.viewFullContent}`
          : value
      }
      data-table-preview-bounded={showOpenRecord ? "true" : undefined}
    >
      <GridCellText rowHeight={rowHeight} scalar={GRID_FIELD_PRESENTATION[field.type] === "scalar"}>
        {value ? highlight(value) : "-"}
      </GridCellText>
      {showOpenRecord ? (
        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground no-underline">
          {messages.operation.viewFullContent}
        </span>
      ) : null}
    </Link>
  );
}
