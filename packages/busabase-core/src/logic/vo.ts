import "server-only";

import type {
  AuditAction,
  AuditEventVO,
  BaseFieldVO,
  BaseVO,
  CommentMentionVO,
  CommentSubjectType,
  CommentVO,
  CommitVO,
  FieldType,
  NodeSearchResultVO,
  NodeVO,
  OperationKind,
  OperationStatus,
  OperationVO,
  RecordLinkVO,
  ReviewVO,
  UserRefVO,
  ViewConfigVO,
  ViewFilterConditionVO,
  ViewGroupByVO,
  ViewSortVO,
  ViewSummaryFunction,
  ViewType,
  ViewVO,
} from "busabase-contract/types";
import {
  isGridRowHeight,
  isViewSummaryFunction,
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  VIEW_GROUP_MAX_LEVELS,
} from "busabase-contract/types";
import { iStringFromText } from "openlib/i18n/i-string";
import type {
  AuditEventPO,
  BaseFieldPO,
  BasePO,
  CommentPO,
  CommitPO,
  NodeListPO,
  OperationPO,
  RecordLinkPO,
  ReviewPO,
  ViewPO,
} from "../db/schema";
import { toPublicAuditMetadata } from "./source-attribution";

export const toIso = (date: Date | null) => (date ? date.toISOString() : null);

export type UserRefMap = Map<string, UserRefVO>;

const userRef = (users: UserRefMap | undefined, userId: string): UserRefVO | null =>
  users?.get(userId) ?? null;

/**
 * `busabase_field_values.valueText` is the tsvector/pg_trgm-indexed
 * projection the older full-text `search` endpoint ranks/paginates against
 * at the SQL level — raising this trades some storage/index size for search
 * fidelity, not a free lunch, so it's a deliberate ceiling, not "as large as
 * possible." 8,000 chars (~a few paragraphs) covers the vast majority of
 * real long-field content while keeping the GIN indexes reasonably sized.
 * `grep`'s records adapter (Unified Grep P2b, `logic/grep.ts`) reads
 * `headCommit.payload` directly — genuinely untruncated, no ceiling at all —
 * for exactly the cases this projection still can't reach. That split — a
 * bounded, indexed projection for ranked `search` and an unbounded, unindexed
 * scan for `grep` — is the deliberate search-vs-grep fidelity tradeoff.
 * Previously 1,024.
 */
export const VALUE_TEXT_INDEX_LIMIT = 8_000;
// `whiteboard` stores a structured { scene, previewSvg } composite (not
// prose) — same treatment as json/attachment/relation: no full-text index,
// stored verbatim in valueJson.
// `member` joins them: its value is user ids, which are opaque to a human
// searching by name. Indexing the ids would add noise; indexing resolved names
// would put a denormalised copy of the member directory in the search index and
// turn a display-name change into a data migration.
const JSON_LIKE_FIELD_TYPES = new Set<FieldType>([
  "json",
  "attachment",
  "drive",
  "skill",
  "relation",
  "member",
  "whiteboard",
]);
const DATE_FIELD_TYPES = new Set<FieldType>(["date", "created_time", "updated_time"]);

const trimIndexText = (value: string) =>
  value.length > VALUE_TEXT_INDEX_LIMIT ? value.slice(0, VALUE_TEXT_INDEX_LIMIT) : value;

const parseJsonString = (value: string) => {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export const normalizeFieldValue = (value: unknown, fieldType?: FieldType) => {
  if (value === null || value === undefined) {
    return {};
  }
  if (fieldType && JSON_LIKE_FIELD_TYPES.has(fieldType)) {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    return {
      valueText: null,
      valueJson: typeof value === "string" ? parseJsonString(value) : value,
      valueHash:
        serialized.length > 256 ? `${serialized.length}:${serialized.slice(0, 128)}` : null,
    };
  }
  if (typeof value === "string") {
    const maybeDate = DATE_FIELD_TYPES.has(fieldType as FieldType) ? new Date(value) : null;
    return {
      valueText: trimIndexText(value),
      valueDate: maybeDate && !Number.isNaN(maybeDate.getTime()) ? maybeDate : null,
      valueHash: value.length > 256 ? `${value.length}:${value.slice(0, 128)}` : null,
    };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { valueText: String(value), valueNumber: value };
  }
  if (typeof value === "boolean") {
    return { valueText: String(value), valueBool: value };
  }

  let serialized = "";
  try {
    serialized = JSON.stringify(value);
  } catch {
    serialized = String(value);
  }
  return {
    valueText: Array.isArray(value) ? trimIndexText(value.join(", ")) : null,
    valueJson: value,
    valueHash: serialized.slice(0, 256),
  };
};

/**
 * A field's options as anyone but `bases.getFieldAgentPrompts` may see them. A
 * Base's fields ride on every record and reach anonymous visitors of a shared
 * Base, so a `skill` field's prompts (up to 50 x 8 KiB) stay behind.
 */
export const publicFieldOptions = (
  options: BaseFieldPO["options"] | null | undefined,
): Omit<BaseFieldPO["options"], "agentPrompts"> => {
  if (!options?.agentPrompts) return options ?? {};
  const { agentPrompts: _agentPrompts, ...rest } = options;
  return rest;
};

export const toFieldVO = (field: BaseFieldPO): BaseFieldVO => ({
  id: field.id,
  baseId: field.baseId,
  slug: field.slug,
  // The text column stores locale-record names JSON-encoded (see iStringToText
  // at the write sites); plain-string names pass through untouched.
  name: iStringFromText(field.name),
  type: field.type as FieldType,
  required: field.required,
  position: field.position,
  options: publicFieldOptions(field.options),
});

export const toBaseVO = (base: BasePO, fields: BaseFieldPO[]): BaseVO => ({
  id: base.id,
  nodeId: base.nodeId,
  slug: base.slug,
  name: base.name,
  description: base.description,
  reviewPolicy: base.reviewPolicy,
  createdAt: base.createdAt.toISOString(),
  archivedAt: toIso(base.archivedAt),
  fields: fields.sort((a, b) => a.position - b.position).map(toFieldVO),
});

// `view.type` is a free-text DB column; map it to a known ViewType, defaulting
// any unrecognized value to "table" so a bad row can never crash a render.
const KNOWN_VIEW_TYPES: readonly ViewType[] = ["table", "gallery", "kanban", "calendar", "gantt"];
const toViewType = (raw: string): ViewType =>
  (KNOWN_VIEW_TYPES as readonly string[]).includes(raw) ? (raw as ViewType) : "table";

const normalizeFieldWidths = (value: unknown): Record<string, number> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const widths = Object.fromEntries(
    Object.entries(value).flatMap(([slug, width]) => {
      if (!slug || typeof width !== "number" || !Number.isFinite(width)) {
        return [];
      }
      return [
        [slug, Math.min(VIEW_FIELD_MAX_WIDTH, Math.max(VIEW_FIELD_MIN_WIDTH, Math.round(width)))],
      ];
    }),
  );
  return Object.keys(widths).length > 0 ? widths : undefined;
};

/**
 * Stored grouping, minus anything malformed. Whether the named field still
 * exists and is still groupable is the reader's call (the Base can change after
 * the view was saved), so only the shape is checked here.
 */
const normalizeGroupBy = (value: unknown): ViewGroupByVO[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const levels = value.flatMap((entry): ViewGroupByVO[] => {
    if (!entry || typeof entry !== "object") return [];
    const { fieldSlug, fieldId, direction } = entry as Record<string, unknown>;
    if (typeof fieldSlug !== "string" || !fieldSlug) return [];
    return [
      {
        fieldSlug,
        ...(typeof fieldId === "string" && fieldId ? { fieldId } : {}),
        direction: direction === "desc" ? "desc" : "asc",
      },
    ];
  });
  return levels.length > 0 ? levels.slice(0, VIEW_GROUP_MAX_LEVELS) : undefined;
};

/** Stored footer summaries, minus unknown functions. Field-type fit is checked by readers. */
const normalizeFieldSummaries = (
  value: unknown,
): Record<string, ViewSummaryFunction> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const summaries = Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, ViewSummaryFunction] =>
        entry[0].length > 0 && isViewSummaryFunction(entry[1]),
    ),
  );
  return Object.keys(summaries).length > 0 ? summaries : undefined;
};

export const normalizeViewConfig = (config: ViewPO["config"] | ViewConfigVO): ViewConfigVO => ({
  filters: (config.filters ?? []) as ViewFilterConditionVO[],
  filterConjunction: (config as ViewConfigVO).filterConjunction,
  sorts: (config.sorts ?? []) as ViewSortVO[],
  visibleFieldSlugs: config.visibleFieldSlugs,
  fieldOrderSlugs: (config as ViewConfigVO).fieldOrderSlugs,
  hiddenFieldSlugs: (config as ViewConfigVO).hiddenFieldSlugs,
  autoShowNewFields: (config as ViewConfigVO).autoShowNewFields,
  fieldWidths: normalizeFieldWidths((config as ViewConfigVO).fieldWidths),
  rowHeight: isGridRowHeight((config as ViewConfigVO).rowHeight)
    ? (config as ViewConfigVO).rowHeight
    : undefined,
  groupBy: normalizeGroupBy((config as ViewConfigVO).groupBy),
  fieldSummaries: normalizeFieldSummaries((config as ViewConfigVO).fieldSummaries),
  // Per-view-type presentation config — passed through untouched for the types
  // that don't use a given field (a table ignores coverFieldSlug, etc.).
  // `undefined` means Auto (first attachment field), while `null` explicitly
  // disables covers. Preserve that distinction across the API boundary.
  coverFieldSlug: (config as ViewConfigVO).coverFieldSlug,
  coverFit: (config as ViewConfigVO).coverFit,
  cardSize: (config as ViewConfigVO).cardSize,
  showFieldLabels: (config as ViewConfigVO).showFieldLabels,
  stackByFieldSlug: (config as ViewConfigVO).stackByFieldSlug ?? null,
  dateFieldSlug: (config as ViewConfigVO).dateFieldSlug ?? null,
  startFieldSlug: (config as ViewConfigVO).startFieldSlug ?? null,
  endFieldSlug: (config as ViewConfigVO).endFieldSlug ?? null,
  ganttScale: (config as ViewConfigVO).ganttScale,
});

export const toViewVO = (view: ViewPO, users?: UserRefMap): ViewVO => ({
  id: view.id,
  baseId: view.baseId,
  slug: view.slug,
  name: view.name,
  description: view.description,
  type: toViewType(view.type),
  config: normalizeViewConfig(view.config),
  status: view.status === "archived" ? "archived" : "active",
  position: view.position,
  createdBy: view.createdBy,
  createdByUser: userRef(users, view.createdBy),
  archivedAt: toIso(view.archivedAt),
  createdAt: view.createdAt.toISOString(),
  updatedAt: view.updatedAt.toISOString(),
});

// `hasChildren` defaults to `children.length > 0` — accurate for every
// existing caller, which always hands `toNodeVO` a node's REAL (untruncated)
// children. Only `listNodes`'s depth-bounded path ever passes an explicit
// override (`true` for a node at the depth boundary whose real children exist
// but weren't fetched, so `children` is `[]` yet `hasChildren` must stay
// `true` to keep the sidebar's expand affordance).
//
// `shared` is the node's OWN live public share (see `NodeVO.shared`). It is
// resolved from a sibling table (`busabase_node_shares`) rather than the node
// row, so only a caller that batched that lookup passes it; `undefined` here
// means "not resolved" and is left OFF the VO entirely rather than emitted as
// a false that a client would read as "definitely not shared".
//
// `sharedViaAncestor` rides on the same resolution: it is only meaningful next
// to `shared` (the materialized `effectivePublicScope` alone cannot tell an own
// share from an inherited one), so it is emitted exactly when `shared` is.
export const toNodeVO = (
  node: NodeListPO,
  baseId: string | null,
  children: NodeVO[] = [],
  hasChildren: boolean = children.length > 0,
  shared?: boolean,
): NodeVO => ({
  id: node.id,
  parentId: node.parentId,
  type: node.type,
  slug: node.slug,
  name: node.name,
  description: node.description,
  metadata: node.metadata ?? {},
  settings: node.settings ?? {},
  explicitVisibility: node.explicitVisibility ?? null,
  icon: node.icon ?? null,
  position: node.position,
  createdAt: node.createdAt.toISOString(),
  updatedAt: node.updatedAt.toISOString(),
  archivedAt: toIso(node.archivedAt),
  baseId,
  children,
  hasChildren,
  ...(shared === undefined
    ? {}
    : { shared, sharedViaAncestor: !shared && node.effectivePublicScope != null }),
});

/**
 * Cheap projection for `nodes.searchByName` (see `logic/nodes.ts`'s
 * `searchNodesByName`) — deliberately a much smaller shape than `toNodeVO`'s
 * `NodeVO` (no `description`/`metadata`/tree). `path` is the route this node
 * navigates to (`/${type}/${slug}`), the same convention `nodeHref`
 * (dashboard-shell.tsx) and `fileResultHref` (logic/search.ts) already use —
 * every registered built-in node type has `hasDetail: true`, so this is
 * never conditional.
 */
export const toNodeSearchResultVO = (node: NodeListPO): NodeSearchResultVO => ({
  id: node.id,
  type: node.type,
  name: node.name,
  slug: node.slug,
  path: `/${node.type}/${node.slug}`,
  updatedAt: node.updatedAt.toISOString(),
  icon: node.icon,
});

export const toRecordLinkVO = (link: RecordLinkPO): RecordLinkVO => ({
  id: link.id,
  baseId: link.baseId,
  fieldId: link.fieldId,
  fieldSlug: link.fieldSlug,
  sourceRecordId: link.sourceRecordId,
  targetBaseId: link.targetBaseId,
  targetRecordId: link.targetRecordId,
  commitId: link.commitId,
  position: link.position,
  createdAt: link.createdAt.toISOString(),
  updatedAt: link.updatedAt.toISOString(),
});

export const toCommitVO = (commit: CommitPO, users?: UserRefMap): CommitVO => ({
  id: commit.id,
  baseId: commit.baseId,
  targetType: commit.targetType,
  nodeId: commit.nodeId,
  operationId: commit.operationId,
  parentCommitId: commit.parentCommitId,
  payload: commit.payload,
  operation: commit.operation as OperationKind,
  message: commit.message,
  author: commit.author,
  authorUser: userRef(users, commit.author),
  createdAt: commit.createdAt.toISOString(),
});

export const toReviewVO = (review: ReviewPO, users?: UserRefMap): ReviewVO => ({
  id: review.id,
  changeRequestId: review.changeRequestId,
  reviewerId: review.reviewerId,
  reviewer: userRef(users, review.reviewerId),
  verdict: review.verdict,
  reason: review.reason,
  visibleOperationHeads: review.visibleOperationHeads,
  createdAt: review.createdAt.toISOString(),
});

/** The agent or key a comment was written through; null when typed by the person. */
export const commentVia = (comment: Pick<CommentPO, "sourceMeta">): string | null =>
  comment.sourceMeta?.agent?.name ?? comment.sourceMeta?.apiKeyName ?? null;

/**
 * `mentions` are passed in rather than read here: they live in their own table,
 * and every caller already batches one `loadCommentMentions` query for the
 * whole thread instead of paying an N+1 per comment.
 */
export const toCommentVO = (
  comment: CommentPO,
  users?: UserRefMap,
  mentions: CommentMentionVO[] = [],
): CommentVO => ({
  id: comment.id,
  subjectType: comment.subjectType as CommentSubjectType,
  subjectId: comment.subjectId,
  recordId: comment.recordId,
  changeRequestId: comment.changeRequestId,
  operationId: comment.operationId,
  commitId: comment.commitId,
  nodeId: comment.nodeId,
  rootCommentId: comment.rootCommentId,
  authorId: comment.authorId,
  author: userRef(users, comment.authorId),
  via: commentVia(comment),
  body: comment.body,
  mentions,
  resolvedAt: comment.resolvedAt?.toISOString() ?? null,
  resolvedBy: comment.resolvedBy,
  resolvedByUser: comment.resolvedBy ? (users?.get(comment.resolvedBy) ?? null) : null,
  editedAt: comment.editedAt?.toISOString() ?? null,
  deletedAt: comment.deletedAt?.toISOString() ?? null,
  createdAt: comment.createdAt.toISOString(),
  updatedAt: comment.updatedAt.toISOString(),
});

export const toAuditEventVO = (event: AuditEventPO, users?: UserRefMap): AuditEventVO => {
  const publicSource = toPublicAuditMetadata(event.metadata);
  return {
    id: event.id,
    action: event.action as AuditAction,
    actorId: event.actorId,
    actor: userRef(users, event.actorId),
    sourceAttribution: publicSource.sourceAttribution,
    baseId: event.baseId,
    recordId: event.recordId,
    changeRequestId: event.changeRequestId,
    operationId: event.operationId,
    commitId: event.commitId,
    metadata: publicSource.metadata,
    createdAt: event.createdAt.toISOString(),
  };
};

export const toOperationVO = (
  item: OperationPO,
  headCommit: CommitPO,
  baseFields: Record<string, unknown> | null,
  users?: UserRefMap,
): OperationVO => ({
  id: item.id,
  changeRequestId: item.changeRequestId,
  baseId: item.baseId,
  targetType: item.targetType,
  nodeId: item.nodeId,
  operation: item.operation as OperationKind,
  status: item.status as OperationStatus,
  targetRecordId: item.targetRecordId,
  targetViewId: item.targetViewId,
  filePath: item.filePath,
  sourceRecordId: item.sourceRecordId,
  sourceCommitId: item.sourceCommitId,
  baseCommitId: item.baseCommitId,
  headCommitId: item.headCommitId,
  deleteMode: "archive",
  mergedRecordId: item.mergedRecordId,
  mergedViewId: item.mergedViewId,
  position: item.position,
  createdAt: item.createdAt.toISOString(),
  updatedAt: item.updatedAt.toISOString(),
  headCommit: toCommitVO(headCommit, users),
  baseFields,
});
