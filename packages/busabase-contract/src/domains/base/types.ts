// View objects owned by the base domain (structured records + views).
import type { AttachmentRef } from "open-domains/attachments/types";
import type { iString } from "openlib/i18n/i-string";
import type { z } from "zod";
import type { ApiKeyPermissionLevel } from "../../access-control/api-key-level";
import type { CommitVO, FieldType, LookupRollup, UserRefVO } from "../../types";
import type { FieldHelp } from "./contract/base-schemas";
import type { recordRevertPreviewSchema } from "./contract/record-schemas";

export type { RecordLayoutConfigVO, RecordLayoutVO } from "./contract/record-layout-schemas";

/** A compact property can appear alongside the record title. Collections use full rows. */
const pinnableFieldTypes = new Set<FieldType>([
  "text",
  "number",
  "date",
  "checkbox",
  "select",
  "member",
  "appUser",
  "url",
  "email",
  "phone",
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
  "auto_number",
  "formula",
]);
export const canPinRecordLayoutField = (type: FieldType): boolean => pinnableFieldTypes.has(type);

export interface AssetAttachmentRef extends AttachmentRef {
  attachmentId: string;
  assetId?: string;
}

export interface BaseFieldVO {
  id: string;
  baseId: string;
  slug: string;
  /**
   * Display name — a plain string or a locale-keyed record
   * (e.g. { en: "Company", "zh-CN": "公司" }). Resolve with iStringParse.
   */
  name: iString;
  type: FieldType;
  required: boolean;
  position: number;
  options: {
    help?: FieldHelp;
    ai?: {
      model?: string;
      prompt?: string;
      reviewRequired?: boolean;
      sourceFieldIds?: string[];
    };
    attachment?: {
      maxFiles?: number;
      allowedMimeTypes?: string[];
      maxFileSize?: number;
    };
    choices?: Array<{
      color?: string;
      id: string;
      name: string;
    }>;
    code?: {
      language?: string;
    };
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    date?: {
      includeTime?: boolean;
      timezone?: string;
    };
    embed?: {
      aspectRatio?: "16:9" | "4:3" | "1:1";
      height?: number;
      providers?: string[];
    };
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    formula?: {
      expression: string;
      format?: "auto" | "number" | "currency" | "percent" | "date";
      precision?: number;
      currency?: string;
    };
    inverseFieldId?: string;
    /** Read-only reverse column of this relation field id on the target Base. */
    reverseOfFieldId?: string;
    // Must mirror the contract's fieldOptionsSchema — see base-schemas.ts there.
    lookup?: {
      relationFieldSlug: string;
      targetFieldSlug: string;
      rollup?: LookupRollup;
      limit?: "all" | "first";
    };
    multiple?: boolean;
    targetBaseId?: string;
    number?: {
      format?: "plain" | "currency";
      currency?: string;
      locale?: string;
    };
  };
}

/** Read a reverse relation's forward-field id, tolerating malformed legacy options. */
export const reverseOfFieldIdOf = (field: {
  type: string;
  options?: Record<string, unknown> | null;
}): string | null => {
  if (field.type !== "relation") return null;
  const value = field.options?.reverseOfFieldId;
  return typeof value === "string" && value.length > 0 ? value : null;
};

export const isReverseRelationField = (field: {
  type: string;
  options?: Record<string, unknown> | null;
}): boolean => reverseOfFieldIdOf(field) !== null;

export interface BaseVO {
  id: string;
  nodeId: string;
  slug: string;
  name: string;
  description: string;
  reviewPolicy: {
    kind: "single";
    requiredApprovals: number;
  };
  createdAt: string;
  archivedAt?: string | null;
  fields: BaseFieldVO[];
  /**
   * The viewer's effective node-level permission on this Base (workspace
   * baseline + node grants + credential ceiling). Only set by `bases.get`;
   * absent on list/embedded Bases.
   */
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}

export type ViewFilterOperator =
  | "contains"
  | "equals"
  | "not_empty"
  | "is_empty"
  | "is_true"
  | "is_false";

export interface ViewFilterVO {
  fieldSlug: string;
  fieldId?: string;
  operator: ViewFilterOperator;
  value?: unknown;
}

export type ViewFilterConjunction = "and" | "or";

export interface ViewFilterGroupVO {
  conjunction: ViewFilterConjunction;
  conditions: ViewFilterConditionVO[];
}

export type ViewFilterConditionVO = ViewFilterVO | ViewFilterGroupVO;

export const isViewFilterGroup = (
  condition: ViewFilterConditionVO,
): condition is ViewFilterGroupVO => "conditions" in condition;

export const flattenViewFilters = (conditions: readonly ViewFilterConditionVO[]): ViewFilterVO[] =>
  conditions.flatMap((condition) =>
    isViewFilterGroup(condition) ? flattenViewFilters(condition.conditions) : [condition],
  );

/** Map leaves without losing the enclosing boolean expression. */
export const mapViewFilters = (
  conditions: readonly ViewFilterConditionVO[],
  map: (filter: ViewFilterVO) => ViewFilterVO,
): ViewFilterConditionVO[] =>
  conditions.map((condition) =>
    isViewFilterGroup(condition)
      ? { ...condition, conditions: mapViewFilters(condition.conditions, map) }
      : map(condition),
  );

/** Ad-hoc rules always narrow the complete saved expression. */
export const combineViewFilters = (
  config: Pick<ViewConfigVO, "filters" | "filterConjunction"> | undefined,
  adHocFilters: readonly ViewFilterVO[] = [],
): ViewFilterConditionVO[] => [
  ...(config?.filters.length
    ? config.filterConjunction === "or"
      ? [{ conjunction: "or" as const, conditions: config.filters }]
      : config.filters
    : []),
  ...adHocFilters,
];

export interface ViewSortVO {
  direction: "asc" | "desc";
  fieldSlug: string;
  fieldId?: string;
}

export type ViewType = "table" | "gallery" | "kanban" | "calendar" | "gantt";
export type GalleryCoverFit = "cover" | "fit";
export type GalleryCardSize = "small" | "medium" | "large";
export type GanttScale = "week" | "month";

export const VIEW_FIELD_MIN_WIDTH = 92;
export const VIEW_FIELD_MAX_WIDTH = 640;

export const GRID_ROW_HEIGHT_PRESETS = ["short", "medium", "tall", "extra-tall"] as const;
export type GridRowHeight = (typeof GRID_ROW_HEIGHT_PRESETS)[number];

/**
 * View-local table density. Only the preset NAME is persisted; this is the pixel
 * mapping. `medium` is the default for views without a saved height and was
 * tightened from 48px to 40px (2026-12) for a denser, Notion/Linear-like grid —
 * still tall enough for a single line of text, a 24px chip row, and a 24px
 * attachment thumbnail.
 */
export const GRID_ROW_HEIGHTS = {
  short: 32,
  medium: 40,
  tall: 96,
  "extra-tall": 144,
} as const satisfies Record<GridRowHeight, number>;

export const isGridRowHeight = (value: unknown): value is GridRowHeight =>
  typeof value === "string" && Object.hasOwn(GRID_ROW_HEIGHTS, value);

/** Safe for old views and malformed settings imported from older deployments. */
export const getGridRowHeight = (value: unknown): number =>
  isGridRowHeight(value) ? GRID_ROW_HEIGHTS[value] : GRID_ROW_HEIGHTS.medium;

/**
 * Field types whose STORED value is itself a grouping key under the grid's
 * bucketing (a select choice id, a checkbox boolean), so a SQL GROUP BY yields
 * exactly the buckets a client builds from the same records. `records.groupBy`
 * accepts only these by default, and a table view may group only by these.
 */
export const GROUPABLE_FIELD_TYPES: ReadonlySet<string> = new Set(["select", "checkbox"]);

/**
 * Field types with a numeric value column, the only ones `records.groupBy` can
 * `sum` / `avg` / `min` / `max` exactly (other types have nothing to add up).
 */
export const NUMERIC_AGGREGATE_FIELD_TYPES: ReadonlySet<string> = new Set([
  "number",
  "auto_number",
]);

/** A table view groups by at most this many fields. Stored as an array so it can grow. */
export const VIEW_GROUP_MAX_LEVELS = 1;

/**
 * Field types whose value is always set by the system (timestamps, authors,
 * running numbers): "filled" / "empty" would always read every record / none,
 * so those summaries are not offered for them.
 */
export const ALWAYS_SET_FIELD_TYPES: ReadonlySet<string> = new Set([
  "created_time",
  "updated_time",
  "created_by",
  "updated_by",
  "auto_number",
]);

/**
 * Column summary functions a table view can show in its footer row.
 * `filled` / `empty` / `percent_filled` follow the `not_empty` view filter;
 * `checked` / `unchecked` / `percent_checked` follow the `is_true` filter.
 */
export const VIEW_SUMMARY_FUNCTIONS = [
  "sum",
  "avg",
  "min",
  "max",
  "filled",
  "empty",
  "percent_filled",
  "checked",
  "unchecked",
  "percent_checked",
] as const;
export type ViewSummaryFunction = (typeof VIEW_SUMMARY_FUNCTIONS)[number];

/** Functions that need a numeric value column (see `NUMERIC_AGGREGATE_FIELD_TYPES`). */
export const NUMERIC_VIEW_SUMMARY_FUNCTIONS: readonly ViewSummaryFunction[] = [
  "sum",
  "avg",
  "min",
  "max",
];
/** The filled family: whether a value is present, for fields that can be left empty. */
export const FILLED_VIEW_SUMMARY_FUNCTIONS: readonly ViewSummaryFunction[] = [
  "filled",
  "empty",
  "percent_filled",
];
/** The checked family, offered instead of the filled family on a checkbox. */
export const CHECKBOX_VIEW_SUMMARY_FUNCTIONS: readonly ViewSummaryFunction[] = [
  "checked",
  "unchecked",
  "percent_checked",
];

export const isViewSummaryFunction = (value: unknown): value is ViewSummaryFunction =>
  typeof value === "string" && (VIEW_SUMMARY_FUNCTIONS as readonly string[]).includes(value);

/**
 * The summary functions a field supports, in menu order — the
 * one list both the footer menu and the server's write validation read.
 * A checkbox counts checked boxes (an unchecked box is still a value, so
 * "filled" would always be 100%); always-set system fields get no filled
 * family. Reverse relations are counted from their live linked records.
 */
export const getViewSummaryFunctions = (
  field: Pick<BaseFieldVO, "type" | "options">,
): readonly ViewSummaryFunction[] => {
  if (field.type === "checkbox") return CHECKBOX_VIEW_SUMMARY_FUNCTIONS;
  const numeric = NUMERIC_AGGREGATE_FIELD_TYPES.has(field.type)
    ? NUMERIC_VIEW_SUMMARY_FUNCTIONS
    : [];
  const filled = ALWAYS_SET_FIELD_TYPES.has(field.type) ? [] : FILLED_VIEW_SUMMARY_FUNCTIONS;
  return [...numeric, ...filled];
};

/** Whether `fn` is a summary this field supports. */
export const isViewSummaryFunctionAllowed = (
  field: Pick<BaseFieldVO, "type" | "options">,
  fn: unknown,
): boolean => isViewSummaryFunction(fn) && getViewSummaryFunctions(field).includes(fn);

export interface ViewGroupByVO {
  fieldSlug: string;
  /** Stable field identity — survives slug reuse; preferred over the slug when present. */
  fieldId?: string;
  direction: "asc" | "desc";
}

export interface ViewConfigVO {
  filters: ViewFilterConditionVO[];
  /** Legacy configs omit this and retain their implicit AND semantics. */
  filterConjunction?: ViewFilterConjunction;
  sorts: ViewSortVO[];
  visibleFieldSlugs?: string[] | null;
  /** Column order is independent of which fields are visible. */
  fieldOrderSlugs?: string[];
  /** Explicitly hidden fields when following future Base schema additions. */
  hiddenFieldSlugs?: string[];
  /** Omitted legacy allowlists remain manual; omitted live lists remain automatic. */
  autoShowNewFields?: boolean;
  /** Table-only column widths in pixels, keyed by field slug. */
  fieldWidths?: Record<string, number>;
  /** Table-only row density; omitted legacy views render as medium (40px). */
  rowHeight?: GridRowHeight;
  /**
   * Table-only grouping. At most `VIEW_GROUP_MAX_LEVELS` entries, each a
   * `select` or `checkbox` field. Omitted or empty means ungrouped.
   */
  groupBy?: ViewGroupByVO[];
  /**
   * Saved table footer summaries, keyed by field slug. Entries may become
   * invalid after fields are deleted or reconfigured. Consumers must resolve
   * them against the Base's current fields before requesting aggregates.
   */
  fieldSummaries?: Record<string, ViewSummaryFunction>;
  /** Attachment cover: gallery defaults to automatic; Kanban defaults to no cover. */
  coverFieldSlug?: string | null;
  coverFit?: GalleryCoverFit;
  /** Gallery-only card size preset. */
  cardSize?: GalleryCardSize;
  /** Card field labels: Kanban defaults to true, gallery defaults to false. */
  showFieldLabels?: boolean;
  // Kanban-only: single-select field that stacks records into columns.
  stackByFieldSlug?: string | null;
  // Calendar-only: date field that positions records on the month grid.
  dateFieldSlug?: string | null;
  // Gantt-only: start/end date fields bounding each bar + axis granularity.
  startFieldSlug?: string | null;
  endFieldSlug?: string | null;
  ganttScale?: GanttScale;
}

export interface ViewVO {
  id: string;
  baseId: string;
  slug: string;
  name: string;
  description: string;
  type: ViewType;
  config: ViewConfigVO;
  status: "active" | "archived";
  /** Shared tab order within the Base; the lowest is the view the Base opens on. */
  position: number;
  createdBy: string;
  createdByUser?: UserRefVO | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const LOOKUP_SOURCE_LIMIT = 25;

export interface LookupComputedVO {
  status: "ready" | "unlinked" | "empty" | "invalid" | "inaccessible";
  /** Safe configuration detail; omitted when the source is unavailable or unauthorized. */
  reason?:
    | "missing_configuration"
    | "missing_relation"
    | "missing_source_configuration"
    | "missing_target_field"
    | "unsupported_source"
    | "unsupported_rollup"
    | "source_base_mismatch"
    | "source_record_archived";
  value: unknown;
  targetField?: BaseFieldVO;
  sourceBaseId?: string;
  sourceBaseSlug?: string;
  sources: Array<{ recordId: string; title: string; value: unknown; headCommitId: string }>;
  sourcesTruncated?: boolean;
  dependencyVersion: string;
  /** Server read-start time, not a causal database revision. */
  dependencyReadAt?: number;
}

/** `records.revertPreview`: what rolling a record back to before a change request would do. */
export type RecordRevertPreviewVO = z.infer<typeof recordRevertPreviewSchema>;

export interface RecordVO {
  id: string;
  baseId: string;
  headCommitId: string;
  parentRecordId: string | null;
  parentCommitId: string | null;
  status: "active" | "archived";
  createdBy: string;
  createdByUser?: UserRefVO | null;
  /**
   * Everyone named by this record's PEOPLE-typed CELLS — `member` field values
   * plus the `created_by` / `updated_by` system fields — keyed by user id.
   *
   * Resolved at read time rather than stored on the commit, for the same reason
   * `lookup` is: a display name or avatar can change without this record ever
   * being written, so a name baked into the commit goes stale silently.
   *
   * An id with no entry here is a person this viewer cannot resolve — a former
   * member, an agent actor, or an anonymous visitor on a public surface (the
   * host deliberately withholds identity there). Clients must fall back to the
   * id, never to an empty cell: "who did this work" is a fact worth keeping
   * even when the name is gone.
   */
  fieldUsers?: Record<string, UserRefVO>;
  /** Current read-time derived values, distinct from the stored commit snapshot. */
  computedFields?: Record<string, LookupComputedVO>;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  base: BaseVO;
  headCommit: CommitVO;
}

export interface RecordLinkVO {
  id: string;
  baseId: string;
  fieldId: string;
  fieldSlug: string;
  sourceRecordId: string;
  targetBaseId: string;
  targetRecordId: string;
  commitId: string;
  position: number;
  createdAt: string;
  updatedAt: string;
}
