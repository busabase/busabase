import type { Announcements, DragEndEvent, UniqueIdentifier } from "@dnd-kit/core";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type {
  BaseFieldVO,
  FieldType,
  ViewConfigVO,
  ViewFilterConditionVO,
  ViewFilterConjunction,
  ViewFilterOperator,
  ViewFilterVO,
  ViewVO,
} from "busabase-contract/types";
import { flattenViewFilters, isViewFilterGroup } from "busabase-contract/types";
import { useReducedMotion } from "framer-motion";
import { Dialog, DialogTitle } from "kui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "kui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "kui/tooltip";
import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  AtSign,
  Binoculars,
  Braces,
  CalendarDays,
  ChevronDown,
  CircleDot,
  Code2,
  Columns3,
  EyeOff,
  FileText,
  Filter,
  GitBranch,
  GripVertical,
  HardDrive,
  Hash,
  Link2,
  ListChecks,
  ListOrdered,
  ListTree,
  type LucideIcon,
  MonitorPlay,
  Paperclip,
  PenTool,
  Phone,
  Plus,
  RotateCcw,
  Sigma,
  Sparkles,
  SquareCheck,
  Trash2,
  Type,
  UserCheck,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmt, useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { fieldVisibilityMessages } from "../../../i18n/field-visibility";
import { isFileFieldType, isReverseRelationDef } from "../../base/field-types";
import { getPrimaryField } from "../../base/utils/primary-field";
import { formatUserRefLabel } from "../helpers/format";
import {
  addViewFilter,
  addViewSort,
  canonicalizeViewFieldConfig,
  clearAllViewFilters,
  clearAllViewSorts,
  clearViewSortAt,
  getAutoShowNewFields,
  getVisibleViewFieldSlugs,
  hideViewField,
  matchesViewField,
  moveViewField,
  moveViewSort,
  resetAllViewFieldWidths,
  resetViewFieldWidth,
  setAutoShowNewFields,
  showAllViewFields,
  showViewField,
  updateViewFilterPath,
  updateViewSortAt,
} from "../helpers/view-config";
import { getViewConfigPatch } from "../helpers/view-config-patch";
import type { ViewSubmitOptions } from "../helpers/view-types";
import { DialogContent } from "./localized-dialog-content";
import { useSpaceMemberRoster } from "./member-field";
import { RecordTitleBadge } from "./record-title-badge";
import { SplitSubmitButton } from "./split-submit-button";
import {
  ACTIVE_VIEW_CONTROL_CLASS_NAME,
  INACTIVE_VIEW_CONTROL_CLASS_NAME,
} from "./view-control-styles";

export type ViewConfigEditorSection = "fields" | "filters" | "sorts";
export type ViewConfigEditorSource = "header" | "toolbar";

export interface ViewConfigEditorRequest {
  focusedFieldId?: string;
  section: ViewConfigEditorSection;
  source: ViewConfigEditorSource;
}

export const FIELD_TYPE_ICONS: Record<FieldType, LucideIcon> = {
  text: Type,
  longtext: AlignLeft,
  markdown: FileText,
  html: Code2,
  code: Code2,
  json: Braces,
  yaml: ListTree,
  whiteboard: PenTool,
  number: Hash,
  formula: Sigma,
  checkbox: SquareCheck,
  date: CalendarDays,
  email: AtSign,
  url: Link2,
  embed: MonitorPlay,
  phone: Phone,
  select: CircleDot,
  multiselect: ListChecks,
  relation: GitBranch,
  member: Users,
  appUser: UserCheck,
  lookup: Binoculars,
  attachment: Paperclip,
  drive: HardDrive,
  skill: Sparkles,
  ai_summary: Sparkles,
  ai_tags: Sparkles,
  created_time: CalendarDays,
  updated_time: CalendarDays,
  created_by: UserRound,
  updated_by: UserRound,
  auto_number: ListOrdered,
};

/**
 * The one picker used for every filter / sort condition control. It replaces the
 * native `<select>`s that were the last un-styled controls in the dialog: same
 * trigger as the rest of the view controls, options can carry a field-type icon,
 * and the popover follows the theme. `data-view-select` marks the trigger so
 * focus restoration and automation can find it; `data-value` mirrors the value.
 */
interface ViewSelectOption {
  value: string;
  label: string;
  icon?: LucideIcon;
}

const VIEW_SELECT_EMPTY = "__view_select_empty__";

function ViewSelect({
  ariaLabel,
  className = "",
  onChange,
  options,
  placeholder,
  value,
}: {
  ariaLabel: string;
  className?: string;
  onChange: (value: string) => void;
  options: ViewSelectOption[];
  /** Label of the "no value" choice; when set, "" is a selectable value. */
  placeholder?: string;
  value: string;
}) {
  // Radix Select reserves "" for "no selection", so the empty choice travels
  // through a sentinel and comes back out as "".
  const items =
    placeholder === undefined
      ? options
      : [{ value: VIEW_SELECT_EMPTY, label: placeholder }, ...options];
  const selected = value === "" && placeholder !== undefined ? VIEW_SELECT_EMPTY : value;
  return (
    <Select
      onValueChange={(next) => onChange(next === VIEW_SELECT_EMPTY ? "" : next)}
      value={selected}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={`h-8 w-full min-w-0 gap-1 rounded-md border-border/70 bg-card px-2 text-xs shadow-none focus:ring-0 focus:ring-offset-0 focus-visible:ring-1 focus-visible:ring-ring [&>span]:min-w-0 [&>span]:truncate ${className}`}
        data-value={value}
        data-view-select=""
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {items.map((option) => {
          const Icon = option.icon;
          return (
            <SelectItem
              className="text-xs"
              data-value={option.value === VIEW_SELECT_EMPTY ? "" : option.value}
              key={option.value}
              value={option.value}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {Icon ? (
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                ) : null}
                <span className="truncate">{option.label}</span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

const FILTER_OPERATORS_BY_KIND = {
  checkbox: ["is_true", "is_false", "is_empty", "not_empty"],
  emptyOnly: ["is_empty", "not_empty"],
  value: ["contains", "equals", "is_empty", "not_empty"],
  // An id compares only as a whole — "contains" half an id means nothing.
  equality: ["equals", "is_empty", "not_empty"],
} as const satisfies Record<string, readonly ViewFilterOperator[]>;

export const getFieldFilterOperators = (type: FieldType): readonly ViewFilterOperator[] => {
  if (type === "checkbox") {
    return FILTER_OPERATORS_BY_KIND.checkbox;
  }
  if (isFileFieldType(type) || type === "relation") {
    return FILTER_OPERATORS_BY_KIND.emptyOnly;
  }
  if (type === "appUser") {
    return FILTER_OPERATORS_BY_KIND.equality;
  }
  return FILTER_OPERATORS_BY_KIND.value;
};

export const viewFilterOperatorNeedsValue = (operator: ViewFilterOperator) =>
  operator === "contains" || operator === "equals";

export function FieldTypeIcon({ field, className }: { field: BaseFieldVO; className?: string }) {
  const Icon = FIELD_TYPE_ICONS[field.type];
  return <Icon aria-hidden="true" className={className} data-field-type-icon={field.type} />;
}

interface ViewConfigToolbarProps {
  config: ViewConfigVO;
  fields: BaseFieldVO[];
  onOpen: (section: ViewConfigEditorSection) => void;
  children?: ReactNode;
  trailingControl?: ReactNode;
}

export function ViewConfigToolbar({
  config,
  fields,
  onOpen,
  children,
  trailingControl,
}: ViewConfigToolbarProps) {
  const messages = useCoreI18n();
  const visible = getVisibleViewFieldSlugs(config, fields);
  const schemaOrder = fields.map((field) => field.slug);
  const customOrder = visible.some((slug, index) => slug !== schemaOrder[index]);
  const widthCount = Object.keys(config.fieldWidths ?? {}).filter((slug) =>
    fields.some((field) => field.slug === slug),
  ).length;
  const items = [
    {
      active: visible.length < fields.length || widthCount > 0 || customOrder,
      count: `${visible.length}/${fields.length}`,
      // "7/7" says nothing; the badge only appears once some fields are hidden.
      showCount: visible.length < fields.length,
      icon: Columns3,
      label: messages.base.viewFields,
      section: "fields" as const,
    },
    {
      active: flattenViewFilters(config.filters).length > 0,
      count: String(flattenViewFilters(config.filters).length),
      showCount: flattenViewFilters(config.filters).length > 0,
      icon: Filter,
      label: messages.base.viewFilters,
      section: "filters" as const,
    },
    {
      active: config.sorts.length > 0,
      count: String(config.sorts.length),
      showCount: config.sorts.length > 0,
      icon: ArrowUpDown,
      label: messages.base.viewSorts,
      section: "sorts" as const,
    },
  ];

  return (
    <div
      aria-label={messages.base.viewControlsTitle}
      className="@container/view-controls relative mb-3 flex h-7 min-w-0 items-center gap-1.5 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:gap-0"
      data-testid="view-control-toolbar"
      role="toolbar"
    >
      <div className="flex shrink-0 items-center gap-1.5 [@media(pointer:coarse)]:gap-0">
        {items.map((item) => (
          <button
            aria-label={`${item.label}: ${item.count}`}
            className={`inline-flex size-7 shrink-0 items-center justify-center gap-1.5 rounded-md border font-medium text-xs transition-colors @min-[640px]/view-controls:w-auto @min-[640px]/view-controls:px-2 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 ${
              item.active
                ? `${ACTIVE_VIEW_CONTROL_CLASS_NAME} hover:bg-accent`
                : INACTIVE_VIEW_CONTROL_CLASS_NAME
            }`}
            data-testid={`view-control-${item.section}`}
            key={item.section}
            onClick={() => onOpen(item.section)}
            title={`${item.label}: ${item.count}`}
            type="button"
          >
            <item.icon aria-hidden className="size-3.5" />
            <span className="hidden @min-[640px]/view-controls:inline">{item.label}</span>
            {item.showCount ? (
              <span className="hidden min-w-4 rounded bg-background/80 px-1 text-center text-[10px] leading-4 text-muted-foreground tabular-nums @min-[640px]/view-controls:inline">
                {item.count}
              </span>
            ) : null}
          </button>
        ))}
        {children}
      </div>
      {trailingControl}
    </div>
  );
}

interface ViewFieldsEditorProps {
  config: ViewConfigVO;
  fields: BaseFieldVO[];
  onChange: (config: ViewConfigVO) => void;
  testId: string;
}

interface ViewFieldRowProps {
  config: ViewConfigVO;
  field: BaseFieldVO;
  fields: BaseFieldVO[];
  isPrimary: boolean;
  isVisible: boolean;
  onChange: (config: ViewConfigVO) => void;
  resolveIString: ReturnType<typeof useIString>;
  visibleSlugs: string[];
}

function ViewFieldRowContent({
  config,
  field,
  fields,
  isPrimary,
  isVisible,
  onChange,
  resolveIString,
  visibleSlugs,
  dragHandle,
}: ViewFieldRowProps & { dragHandle?: ReactNode }) {
  const messages = useCoreI18n();
  const hasFilter = flattenViewFilters(config.filters).some((filter) =>
    matchesViewField(filter, field),
  );
  const hasSort = config.sorts.some((sort) => matchesViewField(sort, field));

  return (
    <>
      {dragHandle ?? <span aria-hidden="true" className="size-7 shrink-0" />}
      <input
        aria-label={fmt(messages.base.showFieldAria, { name: resolveIString(field.name) })}
        checked={isVisible}
        disabled={isPrimary || (isVisible && visibleSlugs.length <= 1)}
        onChange={(event) =>
          onChange(
            event.target.checked
              ? showViewField(config, field, fields)
              : hideViewField(config, field, fields),
          )
        }
        type="checkbox"
      />
      <FieldTypeIcon className="size-3.5 shrink-0 text-muted-foreground" field={field} />
      <span className="min-w-0 truncate text-xs">{resolveIString(field.name)}</span>
      {isPrimary ? (
        <RecordTitleBadge
          testId={`view-record-title-${field.id}`}
          tooltip={messages.base.recordTitleViewTooltip}
        />
      ) : null}
      <span className="min-w-0 flex-1" />
      {!isVisible ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
          <EyeOff className="size-3" />
          {messages.base.hiddenField}
        </span>
      ) : null}
      {hasFilter ? (
        <Filter
          aria-label={messages.base.fieldFilterActive}
          className="size-3.5 shrink-0 text-primary"
        />
      ) : null}
      {hasSort ? (
        <ArrowUpDown
          aria-label={messages.base.fieldSortActive}
          className="size-3.5 shrink-0 text-primary"
        />
      ) : null}
      {config.fieldWidths?.[field.slug] !== undefined ? (
        <button
          aria-label={fmt(messages.base.resetFieldWidthAria, {
            name: resolveIString(field.name),
          })}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => onChange(resetViewFieldWidth(config, field.slug))}
          title={messages.base.resetFieldWidth}
          type="button"
        >
          <RotateCcw className="size-3" />
        </button>
      ) : null}
    </>
  );
}

function SortableViewFieldRow(props: ViewFieldRowProps) {
  const messages = useCoreI18n();
  const reduceMotion = useReducedMotion();
  const name = props.resolveIString(props.field.name);
  const {
    attributes,
    isDragging,
    isOver,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({ id: props.field.slug });

  return (
    <div
      className={`flex min-h-10 items-center gap-2 px-3 py-1 ${
        isDragging ? "opacity-0" : ""
      } ${isOver && !isDragging ? "ring-2 ring-inset ring-primary/60" : ""}`}
      data-dragging={isDragging ? "true" : undefined}
      data-reorder-target={isOver && !isDragging ? "true" : undefined}
      data-view-field-slug={props.field.slug}
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: reduceMotion ? undefined : transition,
      }}
    >
      <ViewFieldRowContent
        {...props}
        dragHandle={
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                {...attributes}
                {...listeners}
                aria-label={fmt(messages.base.dragFieldAria, { name })}
                className="inline-flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
                data-testid={`view-field-drag-handle-${props.field.slug}`}
                ref={setActivatorNodeRef}
                type="button"
              >
                <GripVertical aria-hidden="true" className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">{messages.shell.dragToReorder}</TooltipContent>
          </Tooltip>
        }
      />
    </div>
  );
}

function StaticViewFieldRow(props: ViewFieldRowProps) {
  return (
    <div
      className="flex min-h-10 items-center gap-2 px-3 py-1"
      data-view-field-slug={props.field.slug}
    >
      <ViewFieldRowContent {...props} />
    </div>
  );
}

export function ViewFieldsEditor({ config, fields, onChange, testId }: ViewFieldsEditorProps) {
  const messages = useCoreI18n();
  const visibilityMessages = fieldVisibilityMessages[useCoreLocale()];
  const resolveIString = useIString();
  const reduceMotion = useReducedMotion();
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const visibleSlugs = getVisibleViewFieldSlugs(config, fields);
  const visibleSet = new Set(visibleSlugs);
  const hiddenCount = Math.max(0, fields.length - visibleSlugs.length);
  const widthCount = Object.keys(config.fieldWidths ?? {}).filter((slug) =>
    fields.some((field) => field.slug === slug),
  ).length;
  const orderedFields = [
    ...visibleSlugs
      .map((slug) => fields.find((field) => field.slug === slug))
      .filter((field): field is BaseFieldVO => Boolean(field)),
    ...fields.filter((field) => !visibleSet.has(field.slug)),
  ];
  const primaryField = getPrimaryField({ fields });
  const sortableSlugs = visibleSlugs.filter((slug) => slug !== primaryField?.slug);
  const activeField = activeSlug ? fields.find((field) => field.slug === activeSlug) : undefined;
  const getFieldName = (id: UniqueIdentifier) => {
    const field = fields.find((item) => item.slug === String(id));
    return field ? resolveIString(field.name) : String(id);
  };
  const getPosition = (id: UniqueIdentifier) => visibleSlugs.indexOf(String(id)) + 1;
  const announcements: Announcements = {
    onDragStart({ active }) {
      return fmt(messages.base.viewFieldDragStarted, {
        count: visibleSlugs.length,
        name: getFieldName(active.id),
        position: getPosition(active.id),
      });
    },
    onDragOver({ active, over }) {
      if (!over) return messages.base.viewFieldDragOutside;
      return fmt(messages.base.viewFieldDragMoved, {
        count: visibleSlugs.length,
        name: getFieldName(active.id),
        position: getPosition(over.id),
      });
    },
    onDragEnd({ active, over }) {
      if (!over) {
        return fmt(messages.base.viewFieldDragCancelled, { name: getFieldName(active.id) });
      }
      return fmt(messages.base.viewFieldDragDropped, {
        count: visibleSlugs.length,
        name: getFieldName(active.id),
        position: getPosition(over.id),
      });
    },
    onDragCancel({ active }) {
      return fmt(messages.base.viewFieldDragCancelled, { name: getFieldName(active.id) });
    },
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveSlug(null);
    if (!over || active.id === over.id) return;
    const sourceIndex = visibleSlugs.indexOf(String(active.id));
    const targetIndex = visibleSlugs.indexOf(String(over.id));
    if (sourceIndex < 0 || targetIndex < 0) return;
    onChange(
      moveViewField(
        config,
        fields,
        String(active.id),
        String(over.id),
        sourceIndex < targetIndex ? "after" : "before",
      ),
    );
  };

  return (
    <div data-testid={testId}>
      <label className="flex cursor-pointer items-start gap-2 border-border/50 border-b px-3 py-3">
        <input
          aria-label={visibilityMessages.automatic}
          checked={getAutoShowNewFields(config)}
          className="mt-0.5 shrink-0 accent-foreground"
          data-testid="view-auto-show-new-fields"
          onChange={(event) => onChange(setAutoShowNewFields(config, fields, event.target.checked))}
          type="checkbox"
        />
        <span className="min-w-0">
          <span className="block text-xs">{visibilityMessages.automatic}</span>
          <span className="mt-1 block text-muted-foreground text-xs leading-5">
            {getAutoShowNewFields(config)
              ? visibilityMessages.automaticHint
              : visibilityMessages.manualHint}
          </span>
        </span>
      </label>
      <div className="flex items-center justify-between gap-2 border-border/50 border-b px-3 py-2">
        <span className="text-muted-foreground text-xs">
          {fmt(messages.base.hiddenFieldCount, { count: hiddenCount })}
        </span>
        <div className="flex items-center gap-1">
          <button
            className="h-7 rounded px-2 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            disabled={hiddenCount === 0}
            onClick={() => onChange(showAllViewFields(config, fields))}
            type="button"
          >
            {messages.base.showAllFields}
          </button>
          <button
            className="h-7 rounded px-2 text-muted-foreground text-xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
            disabled={widthCount === 0}
            onClick={() => onChange(resetAllViewFieldWidths(config))}
            type="button"
          >
            {messages.base.resetAllWidths}
          </button>
        </div>
      </div>
      <DndContext
        accessibility={{
          announcements,
          screenReaderInstructions: { draggable: messages.base.viewFieldDragInstructions },
        }}
        collisionDetection={(args) => {
          const pointerCollisions = pointerWithin(args);
          return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args);
        }}
        onDragCancel={() => setActiveSlug(null)}
        onDragEnd={handleDragEnd}
        onDragStart={({ active }) => setActiveSlug(String(active.id))}
        sensors={sensors}
      >
        <TooltipProvider delayDuration={250}>
          <SortableContext items={sortableSlugs} strategy={verticalListSortingStrategy}>
            <div className="divide-y divide-border/40">
              {orderedFields.map((field) => {
                const rowProps: ViewFieldRowProps = {
                  config,
                  field,
                  fields,
                  isPrimary: field.id === primaryField?.id,
                  isVisible: visibleSet.has(field.slug),
                  onChange,
                  resolveIString,
                  visibleSlugs,
                };
                return rowProps.isVisible && !rowProps.isPrimary ? (
                  <SortableViewFieldRow {...rowProps} key={field.id} />
                ) : (
                  <StaticViewFieldRow {...rowProps} key={field.id} />
                );
              })}
            </div>
          </SortableContext>
        </TooltipProvider>
        {typeof document === "undefined"
          ? null
          : createPortal(
              <DragOverlay adjustScale={false} dropAnimation={reduceMotion ? null : undefined}>
                {activeField ? (
                  <div
                    className="flex min-h-10 items-center gap-2 rounded border border-border bg-popover px-3 py-1 text-popover-foreground shadow-md"
                    data-testid="view-field-drag-overlay"
                  >
                    <span className="inline-flex size-7 shrink-0 items-center justify-center">
                      <GripVertical aria-hidden="true" className="size-4 text-muted-foreground" />
                    </span>
                    <FieldTypeIcon
                      className="size-3.5 shrink-0 text-muted-foreground"
                      field={activeField}
                    />
                    <span className="min-w-0 truncate text-xs">
                      {resolveIString(activeField.name)}
                    </span>
                  </div>
                ) : null}
              </DragOverlay>,
              document.body,
            )}
      </DndContext>
    </div>
  );
}

interface ViewConfigEditorDialogProps {
  /**
   * Only needed to offer a member PICKER as a `member` filter's value. Optional:
   * a host that renders this without an API client (the chromeless mobile view)
   * degrades to the plain text input, where the value is a raw user id.
   */
  client?: Pick<BusabaseDashboardApiClient, "listSpaceMembers">;
  fields: BaseFieldVO[];
  onClose: () => void;
  onSubmit: (config: Partial<ViewConfigVO>, options?: ViewSubmitOptions) => Promise<void>;
  request: ViewConfigEditorRequest | null;
  view: ViewVO | null;
}

const withContextCondition = (
  config: ViewConfigVO,
  fields: BaseFieldVO[],
  request: ViewConfigEditorRequest,
) => {
  const field = fields.find((item) => item.id === request.focusedFieldId);
  if (!field) {
    return config;
  }
  if (
    request.section === "filters" &&
    !flattenViewFilters(config.filters).some((item) => matchesViewField(item, field))
  ) {
    return addViewFilter(config, field, getFieldFilterOperators(field.type)[0]);
  }
  if (request.section === "sorts" && !config.sorts.some((item) => matchesViewField(item, field))) {
    return addViewSort(config, field);
  }
  return config;
};

const hasInvalidFilters = (config: ViewConfigVO) =>
  flattenViewFilters(config.filters).some(
    (filter) =>
      viewFilterOperatorNeedsValue(filter.operator) &&
      (filter.value === undefined || filter.value === null || String(filter.value).trim() === ""),
  );

export function ViewConfigEditorDialog({
  client,
  fields,
  onClose,
  onSubmit,
  request,
  view,
}: ViewConfigEditorDialogProps) {
  const messages = useCoreI18n();
  const resolveIString = useIString();
  const [section, setSection] = useState<ViewConfigEditorSection>("fields");
  const [draft, setDraft] = useState<ViewConfigVO>({ filters: [], sorts: [] });
  const [baseline, setBaseline] = useState<ViewConfigVO>({ filters: [], sorts: [] });
  const session = useRef<{ request: ViewConfigEditorRequest; viewId: string } | null>(null);
  const [savingMode, setSavingMode] = useState<"request" | "merge" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Reverse relation columns are computed from links and cannot be filtered or
  // sorted by (the server refuses it), so they are not offered here.
  const queryableFields = useMemo(
    () => fields.filter((field) => !isReverseRelationDef(field)),
    [fields],
  );

  useEffect(() => {
    if (!request || !view) {
      session.current = null;
      return;
    }
    // Live query updates must neither overwrite an in-progress draft nor move
    // its comparison baseline forward while this editor session is open.
    if (session.current?.request === request && session.current.viewId === view.id) return;
    session.current = { request, viewId: view.id };
    setSection(request.section);
    setBaseline(view.config);
    setDraft(withContextCondition(view.config, queryableFields, request));
    setError(null);
  }, [queryableFields, request, view]);

  useEffect(() => {
    if (!request?.focusedFieldId) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const editor = document.querySelector('[data-testid="shared-view-config-editor"]');
      const control = editor?.querySelector<HTMLElement>(
        '[data-focused-condition="true"] [data-view-select]',
      );
      control?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  if (!request || !view) {
    return null;
  }

  const patch = getViewConfigPatch(baseline, canonicalizeViewFieldConfig(draft, fields));
  const dirty = Object.keys(patch).length > 0;
  const invalid = hasInvalidFilters(draft);
  const focusedField = fields.find((field) => field.id === request.focusedFieldId);
  const visibleCount = getVisibleViewFieldSlugs(draft, fields).length;

  const submit = async (options?: ViewSubmitOptions) => {
    if (!dirty || invalid || savingMode) {
      return;
    }
    setSavingMode(options?.mergeImmediately ? "merge" : "request");
    setError(null);
    try {
      await onSubmit(patch, options);
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : messages.base.failedQuickViewUpdate,
      );
    } finally {
      setSavingMode(null);
    }
  };

  const discard = () => {
    setDraft(view.config);
    setError(null);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !dirty) {
          onClose();
        }
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90vh] w-[calc(100%-2rem)] overflow-hidden p-0 sm:max-w-2xl"
        data-editor-source={request.source}
        data-testid="shared-view-config-editor"
        onEscapeKeyDown={(event) => {
          if (dirty) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (dirty) event.preventDefault();
        }}
        showCloseButton={false}
      >
        <div className="flex items-center justify-between gap-3 border-border/60 border-b px-4 py-3">
          <div className="min-w-0">
            <DialogTitle>{messages.base.viewControlsTitle}</DialogTitle>
            <div className="truncate text-muted-foreground text-xs">{view.name}</div>
          </div>
          <button
            aria-label={dirty ? messages.base.discardViewChanges : messages.common.close}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            data-testid="view-editor-discard"
            onClick={discard}
            title={dirty ? messages.base.discardViewChanges : messages.common.close}
            type="button"
          >
            <X className="size-4" />
          </button>
        </div>

        {focusedField ? (
          <div
            className="flex items-center gap-2 border-border/50 border-b bg-primary/5 px-4 py-2 text-xs"
            data-focused-field-id={focusedField.id}
            data-testid="header-contextual-view-editor"
          >
            <FieldTypeIcon className="size-3.5 text-primary" field={focusedField} />
            <span className="text-muted-foreground">{messages.base.editingFieldContext}</span>
            <span className="font-medium">{resolveIString(focusedField.name)}</span>
          </div>
        ) : null}

        <div className="grid grid-cols-3 border-border/60 border-b p-1" role="group">
          {(
            [
              [
                "fields",
                messages.base.viewFields,
                `${visibleCount}/${fields.length}`,
                visibleCount < fields.length,
              ],
              [
                "filters",
                messages.base.viewFilters,
                String(flattenViewFilters(draft.filters).length),
                flattenViewFilters(draft.filters).length > 0,
              ],
              [
                "sorts",
                messages.base.viewSorts,
                String(draft.sorts.length),
                draft.sorts.length > 0,
              ],
            ] as const
          ).map(([value, label, count, showCount]) => (
            // Same rule as the toolbar: the count only shows when it says
            // something (filters/sorts > 0, some fields hidden); the accessible
            // name always carries it.
            <button
              aria-label={`${label}: ${count}`}
              aria-pressed={section === value}
              className={`flex h-9 items-center justify-center gap-1.5 rounded text-xs transition-colors ${
                section === value
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
              key={value}
              onClick={() => setSection(value)}
              type="button"
            >
              {label}
              {showCount ? (
                <span aria-hidden="true" className="text-[10px]">
                  {count}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="max-h-[60vh] overflow-y-auto">
          {section === "fields" ? (
            <ViewFieldsEditor
              config={draft}
              fields={fields}
              onChange={setDraft}
              testId="toolbar-shared-fields"
            />
          ) : section === "filters" ? (
            <ViewFiltersEditor
              client={client}
              config={draft}
              fields={queryableFields}
              focusedFieldId={request.focusedFieldId}
              onChange={setDraft}
            />
          ) : (
            <ViewSortsEditor
              config={draft}
              fields={queryableFields}
              focusedFieldId={request.focusedFieldId}
              onChange={setDraft}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-border/60 border-t px-4 py-3">
          <div className="min-w-0 text-xs">
            {error ? (
              <span className="text-destructive">{error}</span>
            ) : invalid ? (
              <span className="text-destructive">{messages.base.filterValueRequired}</span>
            ) : dirty ? (
              <span className="text-muted-foreground">{messages.base.unsavedViewChanges}</span>
            ) : (
              <span className="text-muted-foreground">{messages.base.noViewChanges}</span>
            )}
          </div>
          <SplitSubmitButton
            changeRequestAction={{
              label: messages.base.updateViewRequest,
              loadingLabel: messages.common.submitting,
              onSubmit: () => submit(),
              isLoading: savingMode === "request",
            }}
            disabled={!dirty || invalid || savingMode !== null}
            hint={messages.common.mergeImmediatelyHint}
            immediateAction={{
              label: messages.base.updateViewNow,
              loadingLabel: messages.recordView.merging,
              onSubmit: () => submit({ mergeImmediately: true }),
              isLoading: savingMode === "merge",
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface SectionEditorProps {
  client?: Pick<BusabaseDashboardApiClient, "listSpaceMembers">;
  config: ViewConfigVO;
  fields: BaseFieldVO[];
  focusedFieldId?: string;
  onChange: (config: ViewConfigVO) => void;
}

const findField = (fields: BaseFieldVO[], condition: { fieldId?: string; fieldSlug: string }) =>
  fields.find((field) =>
    condition.fieldId ? field.id === condition.fieldId : field.slug === condition.fieldSlug,
  );

/**
 * "Match: All conditions (AND) / Any condition (OR)" as a kui dropdown rather
 * than a native `<select>`, so it reads like the rest of the view controls.
 * The trigger carries the current value in `data-value` and in its accessible
 * name ("Condition combination: All conditions (AND)").
 */
function FilterConjunctionMenu({
  value,
  onChange,
}: {
  value: ViewFilterConjunction;
  onChange: (next: ViewFilterConjunction) => void;
}) {
  const messages = useCoreI18n();
  const options: Array<[ViewFilterConjunction, string]> = [
    ["and", messages.base.filterMatchAll],
    ["or", messages.base.filterMatchAny],
  ];
  const current = options.find(([option]) => option === value)?.[1] ?? messages.base.filterMatchAll;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${messages.base.filterConjunction}: ${current}`}
        className="inline-flex h-8 items-center gap-1 rounded-md border border-border/70 bg-card px-2 text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent"
        data-testid="view-filter-conjunction"
        data-value={value}
        type="button"
      >
        {current}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuRadioGroup
          onValueChange={(next) => onChange(next as ViewFilterConjunction)}
          value={value}
        >
          {options.map(([option, label]) => (
            <DropdownMenuRadioItem
              className="text-xs"
              data-value={option}
              key={option}
              value={option}
            >
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ViewFiltersEditor({
  client,
  config,
  fields,
  focusedFieldId,
  onChange,
}: SectionEditorProps) {
  const messages = useCoreI18n();
  const resolveIString = useIString();
  const visibleSet = new Set(getVisibleViewFieldSlugs(config, fields));
  const count = flattenViewFilters(config.filters).length;
  const makeFilter = (): ViewFilterVO | undefined => {
    const field = fields[0];
    return field
      ? {
          fieldId: field.id,
          fieldSlug: field.slug,
          operator: getFieldFilterOperators(field.type)[0],
        }
      : undefined;
  };
  const append = (path: number[], group: boolean) => {
    const filter = makeFilter();
    if (!filter || count >= 100) return;
    const condition: ViewFilterConditionVO = group
      ? { conjunction: "or", conditions: [filter] }
      : filter;
    onChange(
      path.length
        ? updateViewFilterPath(config, path, (current) =>
            isViewFilterGroup(current)
              ? { ...current, conditions: [...current.conditions, condition] }
              : current,
          )
        : { ...config, filters: [...config.filters, condition] },
    );
  };
  const groupControls = (conjunction: ViewFilterConjunction, path: number[]) => (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <span aria-hidden="true">{messages.base.filterMatch}</span>
        <FilterConjunctionMenu
          onChange={(next) => {
            onChange(
              path.length
                ? updateViewFilterPath(config, path, (current) =>
                    isViewFilterGroup(current) ? { ...current, conjunction: next } : current,
                  )
                : { ...config, filterConjunction: next },
            );
          }}
          value={conjunction}
        />
      </div>
      <button
        className="rounded px-2 py-1 hover:bg-accent disabled:opacity-50"
        disabled={!fields.length || count >= 100}
        onClick={() => append(path, false)}
        type="button"
      >
        {messages.base.addFilter}
      </button>
      {path.length < 2 ? (
        <button
          className="rounded px-2 py-1 hover:bg-accent disabled:opacity-50"
          disabled={!fields.length || count >= 100}
          onClick={() => append(path, true)}
          type="button"
        >
          {messages.base.addFilterGroup}
        </button>
      ) : null}
      {path.length ? (
        <button
          className="ml-auto rounded px-2 py-1 text-muted-foreground hover:bg-accent hover:text-destructive"
          aria-label={messages.base.removeFilterGroup}
          onClick={() => onChange(updateViewFilterPath(config, path, () => null))}
          type="button"
        >
          <Trash2 className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
  const renderConditions = (conditions: ViewFilterConditionVO[], parentPath: number[]): ReactNode =>
    conditions.map((filter, index) => {
      const path = [...parentPath, index];
      if (isViewFilterGroup(filter))
        return (
          <div
            key={path.join("-")}
            data-testid="view-filter-group"
            className="mx-3 my-2 rounded-md border border-border bg-muted/20"
          >
            {groupControls(filter.conjunction, path)}
            <div className="border-border/40 border-t">
              {renderConditions(filter.conditions, path)}
            </div>
          </div>
        );
      const field = findField(fields, filter);
      if (!field)
        return (
          <div
            key={path.join("-")}
            className="flex items-center justify-between gap-2 px-3 py-2 text-destructive text-xs"
          >
            <span>
              {messages.base.filterMissingField}: {filter.fieldSlug}
            </span>
            <button
              type="button"
              onClick={() => onChange(updateViewFilterPath(config, path, () => null))}
            >
              {messages.base.removeFilter}
            </button>
          </div>
        );
      const operators = getFieldFilterOperators(field.type);
      const operator = operators.includes(filter.operator) ? filter.operator : operators[0];
      const focused = field.id === focusedFieldId;
      return (
        <div
          className={`grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] ${
            focused ? "bg-primary/5" : ""
          }`}
          data-condition-field-slug={field.slug}
          data-focused-condition={focused ? "true" : undefined}
          key={`${filter.fieldId ?? filter.fieldSlug}-${index}`}
        >
          <div className="min-w-0">
            <ViewSelect
              ariaLabel={fmt(messages.base.filterFieldAt, { index: index + 1 })}
              onChange={(nextId) => {
                const nextField = fields.find((item) => item.id === nextId);
                if (nextField) {
                  onChange(
                    updateViewFilterPath(config, path, () => ({
                      fieldId: nextField.id,
                      fieldSlug: nextField.slug,
                      operator: getFieldFilterOperators(nextField.type)[0],
                    })),
                  );
                }
              }}
              options={fields.map((item) => ({
                value: item.id,
                label: resolveIString(item.name),
                icon: FIELD_TYPE_ICONS[item.type],
              }))}
              value={field.id}
            />
            {!visibleSet.has(field.slug) ? (
              <span className="mt-1 flex items-center gap-1 text-muted-foreground text-[10px]">
                <EyeOff className="size-3" />
                {messages.base.hiddenField}
              </span>
            ) : null}
          </div>
          <ViewSelect
            ariaLabel={fmt(messages.base.filterOperatorAt, { index: index + 1 })}
            onChange={(next) => {
              const nextOperator = next as ViewFilterOperator;
              onChange(
                updateViewFilterPath(config, path, () => ({
                  fieldId: field.id,
                  fieldSlug: field.slug,
                  operator: nextOperator,
                  ...(viewFilterOperatorNeedsValue(nextOperator) && filter.value !== undefined
                    ? { value: filter.value }
                    : {}),
                })),
              );
            }}
            options={operators.map((item) => ({
              value: item,
              label: messages.base.filterOperators[item],
            }))}
            value={operator}
          />
          <button
            aria-label={fmt(messages.base.removeFilterAt, { index: index + 1 })}
            className="inline-flex size-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
            onClick={() => onChange(updateViewFilterPath(config, path, () => null))}
            title={messages.base.removeFilter}
            type="button"
          >
            <Trash2 className="size-3.5" />
          </button>
          {viewFilterOperatorNeedsValue(operator) ? (
            <div className="sm:col-span-3">
              <FilterValueControl
                client={client}
                field={field}
                index={index}
                onChange={(value) =>
                  onChange(
                    updateViewFilterPath(config, path, () => ({
                      fieldId: field.id,
                      fieldSlug: field.slug,
                      operator,
                      value,
                    })),
                  )
                }
                value={filter.value}
              />
            </div>
          ) : null}
        </div>
      );
    });
  return (
    <div data-testid="shared-view-filters">
      <div className="flex items-center justify-between border-border/50 border-b px-3 py-2">
        <span className="text-muted-foreground text-xs">
          {fmt(messages.base.viewFilterCount, { count })}
        </span>
        <button
          className="h-7 rounded px-2 text-muted-foreground text-xs hover:bg-accent disabled:opacity-50"
          disabled={!count}
          onClick={() => onChange(clearAllViewFilters(config))}
          type="button"
        >
          {messages.base.clearAllFilters}
        </button>
      </div>
      {groupControls(config.filterConjunction ?? "and", [])}
      {count === 0 ? (
        <div className="px-4 py-8 text-center text-muted-foreground text-xs">
          {messages.base.noViewFilters}
        </div>
      ) : (
        <div className="divide-y divide-border/40">{renderConditions(config.filters, [])}</div>
      )}
    </div>
  );
}

function MemberFilterValueControl({
  client,
  label,
  onChange,
  value,
}: {
  client: Pick<BusabaseDashboardApiClient, "listSpaceMembers">;
  label: string;
  onChange: (value: string) => void;
  value: unknown;
}) {
  const messages = useCoreI18n();
  const rosterQuery = useSpaceMemberRoster(client);
  const selected = typeof value === "string" ? value : "";
  const roster = rosterQuery.data ?? [];
  // A filter can outlive the person it names. Keep the current value selectable
  // so opening the editor does not silently rewrite the saved filter to "".
  const hasSelected = !selected || roster.some((user) => user.id === selected);

  return (
    <ViewSelect
      ariaLabel={label}
      onChange={onChange}
      options={[
        ...(hasSelected
          ? []
          : [{ value: selected, label: formatUserRefLabel(undefined, selected, messages) }]),
        ...roster.map((user) => ({
          value: user.id,
          label: formatUserRefLabel(user, user.id, messages),
        })),
      ]}
      placeholder={messages.base.chooseFilterValue}
      value={selected}
    />
  );
}

function FilterValueControl({
  client,
  field,
  index,
  onChange,
  value,
}: {
  client?: Pick<BusabaseDashboardApiClient, "listSpaceMembers">;
  field: BaseFieldVO;
  index: number;
  onChange: (value: string) => void;
  value: unknown;
}) {
  const messages = useCoreI18n();
  const label = fmt(messages.base.filterValueAt, { index: index + 1 });
  // A `member` filter's value is a USER ID, because that is what the record
  // stores and what `getViewFieldPreviewText` compares on both sides. Typing an
  // id by hand is not a thing a user can do, so this is a picker or nothing.
  if (field.type === "member" && client) {
    return (
      <MemberFilterValueControl client={client} label={label} onChange={onChange} value={value} />
    );
  }
  if (field.type === "select" || field.type === "multiselect") {
    return (
      <ViewSelect
        ariaLabel={label}
        onChange={onChange}
        options={(field.options.choices ?? []).map((choice) => ({
          value: choice.id,
          label: choice.name,
        }))}
        placeholder={messages.base.chooseFilterValue}
        value={value === undefined || value === null ? "" : String(value)}
      />
    );
  }
  return (
    <input
      aria-label={label}
      className="h-8 w-full rounded-md border border-border/70 bg-card px-2 text-xs"
      onChange={(event) => onChange(event.target.value)}
      placeholder={messages.base.filterValue}
      type={
        field.type === "number"
          ? "number"
          : ["date", "created_time", "updated_time"].includes(field.type)
            ? "date"
            : "text"
      }
      value={value === undefined || value === null ? "" : String(value)}
    />
  );
}

function ViewSortsEditor({ config, fields, focusedFieldId, onChange }: SectionEditorProps) {
  const messages = useCoreI18n();
  const resolveIString = useIString();
  const visibleSet = new Set(getVisibleViewFieldSlugs(config, fields));
  return (
    <div data-testid="shared-view-sorts">
      <div className="flex items-center justify-between border-border/50 border-b px-3 py-2">
        <span className="text-muted-foreground text-xs">
          {fmt(messages.base.viewSortCount, { count: config.sorts.length })}
        </span>
        <div className="flex gap-1">
          <button
            className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs transition-colors hover:bg-accent disabled:opacity-50"
            disabled={fields.length === 0}
            onClick={() => {
              const unused = fields.find(
                (field) => !config.sorts.some((sort) => matchesViewField(sort, field)),
              );
              const field = unused ?? fields[0];
              if (field) onChange(addViewSort(config, field));
            }}
            type="button"
          >
            <Plus className="size-3" />
            {messages.base.addSort}
          </button>
          <button
            className="h-7 rounded px-2 text-muted-foreground text-xs transition-colors hover:bg-accent disabled:opacity-50"
            disabled={config.sorts.length === 0}
            onClick={() => onChange(clearAllViewSorts(config))}
            type="button"
          >
            {messages.base.clearAllSorts}
          </button>
        </div>
      </div>
      {config.sorts.length === 0 ? (
        <div className="px-4 py-8 text-center text-muted-foreground text-xs">
          {messages.base.noViewSorts}
        </div>
      ) : (
        <div className="divide-y divide-border/40">
          {config.sorts.map((sort, index) => {
            const field = findField(fields, sort) ?? fields[0];
            if (!field) return null;
            const focused = field.id === focusedFieldId;
            return (
              <div
                className={`grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 px-3 py-2.5 ${
                  focused ? "bg-primary/5" : ""
                }`}
                data-condition-field-slug={field.slug}
                data-focused-condition={focused ? "true" : undefined}
                key={`${sort.fieldId ?? sort.fieldSlug}-${index}`}
              >
                <span className="flex size-5 items-center justify-center rounded bg-muted/60 text-[10px] text-muted-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <ViewSelect
                    ariaLabel={fmt(messages.base.sortFieldAt, { index: index + 1 })}
                    onChange={(nextId) => {
                      const nextField = fields.find((item) => item.id === nextId);
                      if (nextField) {
                        onChange(
                          updateViewSortAt(config, index, {
                            direction: sort.direction,
                            fieldId: nextField.id,
                            fieldSlug: nextField.slug,
                          }),
                        );
                      }
                    }}
                    options={fields.map((item) => ({
                      value: item.id,
                      label: resolveIString(item.name),
                      icon: FIELD_TYPE_ICONS[item.type],
                    }))}
                    value={field.id}
                  />
                  {!visibleSet.has(field.slug) ? (
                    <span className="mt-1 flex items-center gap-1 text-muted-foreground text-[10px]">
                      <EyeOff className="size-3" />
                      {messages.base.hiddenField}
                    </span>
                  ) : null}
                </div>
                <ViewSelect
                  ariaLabel={fmt(messages.base.sortDirectionAt, { index: index + 1 })}
                  onChange={(next) =>
                    onChange(
                      updateViewSortAt(config, index, {
                        ...sort,
                        direction: next as "asc" | "desc",
                      }),
                    )
                  }
                  options={[
                    { value: "asc", label: messages.base.sortAscending },
                    { value: "desc", label: messages.base.sortDescending },
                  ]}
                  value={sort.direction}
                />
                <div className="flex">
                  <button
                    aria-label={fmt(messages.base.moveSortUpAt, { index: index + 1 })}
                    className="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent disabled:opacity-30"
                    disabled={index === 0}
                    onClick={() => onChange(moveViewSort(config, index, "up"))}
                    type="button"
                  >
                    <ArrowUp className="size-3.5" />
                  </button>
                  <button
                    aria-label={fmt(messages.base.moveSortDownAt, { index: index + 1 })}
                    className="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent disabled:opacity-30"
                    disabled={index === config.sorts.length - 1}
                    onClick={() => onChange(moveViewSort(config, index, "down"))}
                    type="button"
                  >
                    <ArrowDown className="size-3.5" />
                  </button>
                  <button
                    aria-label={fmt(messages.base.removeSortAt, { index: index + 1 })}
                    className="inline-flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-destructive"
                    onClick={() => onChange(clearViewSortAt(config, index))}
                    title={messages.base.removeSort}
                    type="button"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
