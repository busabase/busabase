import type { AuditAction } from "../contract/audit-actions";

export type FieldType =
  | "text"
  | "longtext"
  | "markdown"
  | "html"
  | "attachment"
  | "drive"
  | "skill"
  | "relation"
  | "member"
  | "appUser"
  | "number"
  | "date"
  | "checkbox"
  | "select"
  | "multiselect"
  | "url"
  | "embed"
  | "email"
  | "phone"
  | "created_time"
  | "updated_time"
  | "created_by"
  | "updated_by"
  | "auto_number"
  | "ai_summary"
  | "ai_tags"
  | "code"
  | "json"
  | "yaml"
  | "formula"
  | "lookup"
  | "whiteboard";

/** Rollup functions a `lookup` field can apply — mirrors `lookupRollupSchema`. */
export type LookupRollup = "values" | "count" | "sum" | "average" | "min" | "max" | "concatenate";

// OperationKind + NodeType are owned by the node-type registry (single source of truth).
import type { NodeType, OperationKind } from "../domains/registry";
export type { NodeType, OperationKind };

import type { AgentClientVO } from "../contract/agent-client";
import type { PlaybookAttributionVO } from "../contract/playbook-schemas";
// The node custom-avatar shape (emoji or cropped/uploaded image) — single
// source of truth is `NodeIconSchema`; re-exported here so `NodeVO` below (and
// every importer of `busabase-contract/types`) can reference the inferred type
// without reaching into `./node-icon` directly.
import type { NodeIcon } from "./node-icon";

export type { AgentClientVO } from "../contract/agent-client";
export type { PlaybookAttributionVO } from "../contract/playbook-schemas";
export { getAutoShowNewFields, getVisibleViewFieldSlugs } from "../domains/base/utils/view-fields";

export type { NodeIcon } from "./node-icon";
export { NodeIconSchema, type NodeIconSource, resolveNodeIconSource } from "./node-icon";
export type ChangeRequestStatus =
  | "in_review"
  | "changes_requested"
  | "approved"
  | "rejected"
  | "merged"
  | "abandoned"
  | "conflict";
export type OperationStatus = "pending" | "merged" | "archived" | "failed";
export type ChangeRequestTargetType = "base" | "node";
export type BusabaseSourceChannel =
  | "web_ui"
  | "browser"
  | "openapi"
  | "sdk"
  | "cli"
  | "mcp"
  | "skill"
  | "webhook"
  | "automation"
  | "import";
export type ReviewVerdict = "approved" | "rejected";
export type SearchResultKind = "record" | "change_request" | "base" | "file" | "node";
export type CommentSubjectType =
  | "record"
  | "change_request"
  | "operation"
  | "commit"
  | "node"
  | "task";
export type { AuditAction };

export interface UserRefVO {
  id: string;
  name: string | null;
  email: string | null;
  image: string | null;
  role?: string | null;
  /**
   * `true` when the host knows this person is no longer a member of the space
   * the read was made in (they left or were removed). Their id stays in the
   * data and they keep their name; clients show them greyed out. Absent when
   * the host cannot tell (local/OSS, anonymous public reads) — never guess.
   */
  formerMember?: boolean;
}

/** Public, privacy-safe attribution derived from internal source provenance. */
export interface SourceAttributionVO {
  displayName: string | null;
  ownerName: string | null;
  channel: BusabaseSourceChannel | null;
  /** Present only when the write declared a playbook the server could validate. */
  playbook?: PlaybookAttributionVO | null;
  /**
   * Present only when the write named its agent client (`x-busabase-agent`).
   * Self-reported by the caller — a label for readers, not identity.
   */
  agent?: AgentClientVO | null;
}

/**
 * Cheap, name/slug-only match from `nodes.searchByName` — deliberately a much
 * smaller projection than `NodeVO` (no `description`/`metadata`/tree shape):
 * this backs the dashboard's instant quick-jump palette, not the sidebar tree
 * or a node's own detail view. `path` is the route this node navigates to
 * (e.g. `/base/{slug}`), not a filesystem/breadcrumb tree path.
 */
export interface NodeSearchResultVO {
  id: string;
  type: NodeType;
  name: string;
  slug: string;
  path: string;
  updatedAt: string;
  /** Optional: absent on an older server response. See `NodeVO.icon`. */
  icon?: NodeIcon | null;
}

export interface NodeVO {
  /** A `file` node's current file, resolved by node listings only. Picks its icon. */
  file?: { fileName: string; mimeType: string };
  id: string;
  parentId: string | null;
  type: NodeType;
  slug: string;
  name: string;
  description: string;
  /**
   * Free-form extension data — the caller's bag. The product reads nothing here
   * except `version`, a label the user writes and the product never interprets.
   * Kept in sync with `NodeOutput` in `contract/schemas.ts`, which is the shape
   * the wire schema actually validates.
   */
  metadata: Record<string, unknown> & {
    version?: string;
  };
  /**
   * System settings the product DOES read and act on — the opposite of
   * `metadata` above, which is why they are separate fields with separate
   * endpoints. Written only by `PATCH /nodes/{nodeId}/settings`, whose input is
   * a closed schema; the generic metadata endpoint cannot address it.
   *
   * Absent (or an absent key) means "unset". For an AirApp's engine that means
   * "follow the app" — `airapp.json` decides — which is why absence has to stay
   * distinguishable from any particular value.
   */
  settings?: { airappEngine?: "browser" | "local" | "remote" | "site" | null };
  /**
   * This node's OWN declared visibility, or null when it inherits from its
   * ancestors. A real column rather than a metadata key, because it is the node
   * ACL's only explicit input — see `content/spec/node-content-storage.md` (D1).
   */
  explicitVisibility: "private" | "workspace" | "public" | null;
  /**
   * This node's custom avatar (emoji or cropped/uploaded image), or `null`
   * when the node has none and every host falls back to its type icon
   * (`nodeIconForType`). See `NodeIconSchema` for the two variants.
   */
  icon?: NodeIcon | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
  baseId: string | null;
  children: NodeVO[];
  /**
   * Whether this node has children beyond what `children` carries — see the
   * matching field on the contract's `NodeOutput` (contract/schemas.ts) for
   * the full depth-boundary explanation. Optional/omitted is safe to treat
   * as `children.length > 0`.
   */
  hasChildren?: boolean;
  /**
   * This node carries its OWN live public share (`nodes.share`) — see the
   * matching field on the contract's `NodeOutput` (contract/schemas.ts).
   * Optional/omitted means the read path didn't resolve share state at all,
   * NOT that the node is unshared.
   */
  shared?: boolean;
  /**
   * Publicly reachable only through an ancestor's share — see the matching
   * field on the contract's `NodeOutput` (contract/schemas.ts).
   */
  sharedViaAncestor?: boolean;
}

// Keep the plain open-domains `AttachmentRef` available for lower-level file
// upload surfaces that are not part of the Busabase Assets library.
export type { AttachmentRef } from "open-domains/attachments/types";
// `attachment` base field values are stored as asset-backed refs: `id` is the
// stable asset id while `attachmentId` points at the underlying file registry row.
export type { AssetAttachmentRef } from "../domains/base/types";

// Base-domain VOs live in the base domain; re-exported here for the public barrel.
import type { BaseVO, RecordVO, ViewVO } from "../domains/base/types";

export type {
  BaseFieldVO,
  BaseVO,
  GalleryCardSize,
  GalleryCoverFit,
  GanttScale,
  GridRowHeight,
  LookupComputedVO,
  RecordLayoutConfigVO,
  RecordLayoutVO,
  RecordLinkVO,
  RecordRevertPreviewVO,
  RecordVO,
  ViewConfigVO,
  ViewFilterConditionVO,
  ViewFilterConjunction,
  ViewFilterGroupVO,
  ViewFilterOperator,
  ViewFilterVO,
  ViewGroupByVO,
  ViewSortVO,
  ViewSummaryFunction,
  ViewType,
  ViewVO,
} from "../domains/base/types";
export {
  ALWAYS_SET_FIELD_TYPES,
  CHECKBOX_VIEW_SUMMARY_FUNCTIONS,
  canPinRecordLayoutField,
  FILLED_VIEW_SUMMARY_FUNCTIONS,
  GRID_ROW_HEIGHT_PRESETS,
  GRID_ROW_HEIGHTS,
  GROUPABLE_FIELD_TYPES,
  getGridRowHeight,
  getViewSummaryFunctions,
  isGridRowHeight,
  isReverseRelationField,
  isViewSummaryFunction,
  isViewSummaryFunctionAllowed,
  LOOKUP_SOURCE_LIMIT,
  NUMERIC_AGGREGATE_FIELD_TYPES,
  NUMERIC_VIEW_SUMMARY_FUNCTIONS,
  reverseOfFieldIdOf,
  VIEW_FIELD_MAX_WIDTH,
  VIEW_FIELD_MIN_WIDTH,
  VIEW_GROUP_MAX_LEVELS,
  VIEW_SUMMARY_FUNCTIONS,
} from "../domains/base/types";
export type {
  CreateFormDTO,
  FormBoundFieldVO,
  FormFieldBindingVO,
  FormOptionsDTO,
  FormOptionsVO,
  FormPageSourceVO,
  FormShareVO,
  FormSubmitResultVO,
  FormThemeVO,
  FormVO,
  ListFormsDTO,
  ListFormsVO,
  SubmitFormDTO,
  UpdateFormDTO,
} from "../domains/form/types";
export { MAX_FORM_SUBMISSIONS } from "../domains/form/types";

export interface CommitVO {
  id: string;
  baseId: string | null;
  targetType: ChangeRequestTargetType;
  nodeId: string | null;
  operationId: string | null;
  parentCommitId: string | null;
  /**
   * Polymorphic change payload; its shape is determined by `operation`.
   * Intentionally loose here — see the comment on `commitSchema.payload` in
   * `contract/schemas.ts`. Historical commits predate payload validation, and this
   * VO is what history/approval screens read, so it must stay permissive.
   */
  payload: Record<string, unknown>;
  operation: OperationKind;
  message: string;
  author: string;
  authorUser?: UserRefVO | null;
  createdAt: string;
}

export interface OperationVO {
  id: string;
  changeRequestId: string;
  baseId: string | null;
  targetType: ChangeRequestTargetType;
  nodeId: string | null;
  operation: OperationKind;
  status: OperationStatus;
  targetRecordId: string | null;
  targetViewId: string | null;
  filePath: string | null;
  sourceRecordId: string | null;
  sourceCommitId: string | null;
  baseCommitId: string | null;
  headCommitId: string;
  deleteMode: "archive";
  mergedRecordId: string | null;
  mergedViewId: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  headCommit: CommitVO;
  // Canonical "before" values for a true before → after diff. Null for creations
  // and kinds without a field-map prior state (e.g. skill files). See operationSchema.
  baseFields: Record<string, unknown> | null;
}

/**
 * One entry of a merged change request's `mergeSummary.slugChanges`: a restore
 * brought this item back under `toSlug` because another item took `fromSlug`
 * while it sat in the Trash. The item that holds `fromSlug` keeps it.
 */
export interface RestoredSlugChangeVO {
  nodeId: string;
  nodeType: string;
  name: string;
  fromSlug: string;
  toSlug: string;
}

export interface ChangeRequestVO {
  id: string;
  baseId: string | null;
  targetType: ChangeRequestTargetType;
  nodeId: string | null;
  status: ChangeRequestStatus;
  submittedBy: string;
  submittedByUser?: UserRefVO | null;
  sourceAttribution?: SourceAttributionVO | null;
  sourceMeta: Record<string, unknown>;
  reviewPolicySnapshot: Record<string, unknown>;
  mergeSummary: Record<string, unknown>;
  rejectedReason: string | null;
  reviewedAt: string | null;
  mergedAt: string | null;
  createdAt: string;
  updatedAt: string;
  base: BaseVO | null;
  node: NodeVO | null;
  operations: OperationVO[];
  primaryOperation: OperationVO | null;
  operationCount: number;
  reviews: ReviewVO[];
  /** Whether the caller may approve or merge. Set by `changeRequests.get` only. */
  viewerCanApprove?: boolean;
  /** Whether the caller may close this request, including their own pending submission. */
  viewerCanClose?: boolean;
  /** The task it was prepared for. Set by `changeRequests.get`, and on the answer to that change. */
  task?: ChangeRequestTaskVO | null;
}

export interface ChangeRequestTaskVO {
  /** Null, like the title, when the caller may not see the task. */
  id: string | null;
  title: string | null;
  /** Only this person can decide about it now; null once they said yes. */
  heldFor: UserRefVO | null;
  heldForYou: boolean;
  /** What a yes to this names, when it is held for you: see `ApproveTaskInput`. */
  draftsVersion: string | null;
  /** For the agent that prepared it: whose yes it waits for, and how to pass that on. */
  next?: string;
}

export interface ChangeRequestBatchFailureVO {
  changeRequestId: string;
  ok: false;
  error: string;
  code?: string;
  data?: unknown;
}

export interface ChangeRequestReviewBatchResultVO {
  results: Array<
    | {
        changeRequestId: string;
        ok: true;
        status: string;
        changeRequest: ChangeRequestVO;
        commentId?: string;
      }
    | ChangeRequestBatchFailureVO
  >;
}

export interface ChangeRequestMergeBatchResultVO {
  results: Array<
    | {
        changeRequestId: string;
        ok: true;
        status: string;
        changeRequest: ChangeRequestVO;
        record: RecordVO | null;
        view: ViewVO | null;
      }
    | ChangeRequestBatchFailureVO
  >;
}

// Whole-space inbox tab counts (not a capped page) — one number per inbox tab.
export interface ChangeRequestCountsVO {
  review: number;
  changes: number;
  created: number;
  approved: number;
  merged: number;
  rejected: number;
}

// Activity-feed descriptor (discriminated union) — inferred from its zod schema.
export type { ActivityItemVO } from "../contract/activity-schemas";
// The discriminated output of the unified `nodes.get` — one typed detail for
// every node type, replacing the retired per-type get VOs' role as an API
// return type. The per-type VOs below are still each variant's payload.
export type { NodeDetailVO } from "../contract/node-detail-schemas";
// AirApp-domain VOs live in the airapp domain; re-exported here for the public barrel.
export type { AirAppFileVO, AirAppReadFileVO, AirAppVO } from "../domains/airapp/types";
export type {
  AssetDetailVO,
  AssetTextStatus,
  AssetUsageVO,
  AssetVO,
} from "../domains/assets/types";
export type { DriveFileVO, DriveReadFileVO, DriveVO } from "../domains/drive/types";
export type {
  FileNodeMetadata,
  FileNodeVO,
  FileVersionAuthorVO,
  FileVersionListVO,
  FileVersionVO,
} from "../domains/file-node/types";
export type {
  FilePreviewConfigurationStatus,
  FilePreviewConfigVO,
  FilePreviewCredentialSource,
  FilePreviewProvider,
  FilePreviewUnavailableReason,
  FilePreviewVO,
  FileTreeEntriesVO,
  FileTreeFileVO,
  FileTreeFolderEntryVO,
  FileTreeNodeVO,
  FileTreeReadFileVO,
} from "../domains/filetree/types";
// Skill-domain VOs live in the skill domain; re-exported here for the public barrel.
export type { SkillFileVO, SkillReadFileVO, SkillVO } from "../domains/skill/types";
export type {
  UpdatePreviewFileCredentialDTO,
  UpdateVaultSettingsDTO,
  VaultAccessPolicy,
  VaultEnvironment,
  VaultItemInput,
  VaultItemKind,
  VaultItemVO,
  VaultRuntimeEnv,
  VaultScopeType,
  VaultSettingsVO,
} from "../domains/vault/types";

export interface ReviewVO {
  id: string;
  changeRequestId: string;
  reviewerId: string;
  reviewer?: UserRefVO | null;
  verdict: ReviewVerdict;
  reason: string | null;
  visibleOperationHeads: Record<string, string>;
  createdAt: string;
}

export type CommentMentionTargetType = "member" | "agent";

/**
 * Dispatch state of one mention BEFORE a session exists. Once `linked`, the
 * agent session owns running/waiting/done/failed — it is never mirrored here.
 */
export type CommentMentionDispatchStatus = "not_applicable" | "queued" | "linked" | "failed";

/**
 * One mention as the composer submits it. `start`/`end` are UTF-16 code unit
 * offsets into the comment body (see the contract schema for why).
 */
export interface CommentMentionInputDTO {
  type: CommentMentionTargetType;
  id: string;
  start: number;
  end: number;
}

export interface CommentMentionVO {
  id: string;
  type: CommentMentionTargetType;
  targetId: string;
  /** Server-resolved display name; falls back to the raw target id. */
  label: string;
  start: number;
  end: number;
  dispatchStatus: CommentMentionDispatchStatus;
  sessionId: string | null;
  error: string | null;
}

export interface CommentVO {
  id: string;
  subjectType: CommentSubjectType;
  subjectId: string;
  recordId: string | null;
  changeRequestId: string | null;
  operationId: string | null;
  commitId: string | null;
  nodeId: string | null;
  /** Null when this comment opens a discussion; otherwise the id of the comment that did. */
  rootCommentId: string | null;
  authorId: string;
  author?: UserRefVO | null;
  /** The agent client it was written through, as the client named itself. Null for a person. */
  via: string | null;
  /** Empty when `deletedAt` is set. */
  body: string;
  mentions: CommentMentionVO[];
  /** Discussion state; only set on the comment that opened it. */
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolvedByUser?: UserRefVO | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** What the caller may do to this comment. Absent where a comment is only shown. */
  permissions?: CommentPermissionsVO | null;
  /** It names the caller, and they have not answered. Absent where a comment is only shown. */
  waitsForYou?: boolean;
}

export interface CommentPermissionsVO {
  edit: boolean;
  delete: boolean;
  /** Always false on a reply: resolving belongs to the comment that opened the discussion. */
  resolve: boolean;
  reopen: boolean;
}

export interface CommentCountVO {
  /** Discussions not marked resolved. */
  unresolved: number;
  /** Every comment still readable, replies included. */
  total: number;
}

/**
 * One row of the Inbox's Mentions tab.
 *
 * Keyed by comment, not by mention row: being named twice in one comment is
 * legitimate (each occurrence renders its own chip) but it is still one thing
 * to go read, so it is one entry here.
 */
export interface MentionInboxItemVO {
  commentId: string;
  subjectType: CommentSubjectType;
  subjectId: string;
  body: string;
  authorId: string;
  author: UserRefVO | null;
  createdAt: string;
  unread: boolean;
  /**
   * Dashboard-relative path to the comment in context, or null when the
   * subject has no page of its own (a `commit`-scoped comment not attached to
   * a change request — there is no commit detail route). A null href still
   * renders a row.
   */
  href: string | null;
  /** Name of the content it is on. Null when that has none, and on an older server. */
  place: string | null;
}

export interface MentionInboxPageVO {
  items: MentionInboxItemVO[];
  total: number;
  unreadCount: number;
}

export interface ListDiscussionsInput {
  authorId?: string;
  view: "joined" | "open";
  page: number;
  pageSize: number;
}

export interface DiscussionCommentVO {
  commentId: string;
  authorId: string;
  author: UserRefVO | null;
  via: string | null;
  body: string;
  createdAt: string;
}

/** A comment with its replies, or what is said in one task. */
export interface DiscussionVO {
  id: string;
  subjectType: CommentSubjectType;
  subjectId: string;
  place: string | null;
  href: string | null;
  /** Nobody has resolved it, and the change or the task it is about has not ended. */
  open: boolean;
  replies: number;
  first: DiscussionCommentVO;
  /** Null while nobody has answered. */
  last: DiscussionCommentVO | null;
}

export interface DiscussionPageVO {
  items: DiscussionVO[];
  hasMore: boolean;
}

export interface AgentTaskVO {
  /** The change request id; the `cursor` for the page after this task. */
  id?: string;
  /**
   * A preview, like an inbox row: at most 20 operations, field values over 4 KB
   * replaced by a marker. Read `changeRequestPath` when `truncated` is true.
   */
  changeRequest: ChangeRequestVO;
  trigger: "changes_requested" | "ai_mention";
  reviewReason: string | null;
  aiComments: CommentVO[];
  /** Operations or field values were left out of `changeRequest`. Optional: older servers omit it. */
  truncated?: boolean;
  omittedOperationCount?: number;
  /** `/api/v1/change-requests/{id}` — every operation with full field values. */
  changeRequestPath?: string;
}

export interface ListAgentTasksDTO {
  limit?: number;
  cursor?: string;
}

export interface SearchResultVO {
  id: string;
  kind: SearchResultKind;
  title: string;
  body: string;
  eyebrow: string;
  href: string;
  updatedAt: string | null;
  /** Creating actor, or null when the source cannot say. Never render null as a person. */
  createdBy: string | null;
}

export interface SearchResponseVO {
  query: string;
  limit: number;
  offset: number;
  hasMore: boolean;
  results: SearchResultVO[];
  /**
   * True when this search could not see everything in scope: some node content
   * was indexed only up to the projection cap, the file scan ran out of budget,
   * more record values matched than one search ranks (it ranks the newest, or
   * the oldest for ascending sorts), or the time ran out after matches were
   * found: relevance ordering fell back to update order, or only the first rows
   * could be built. Lets a client report a result honestly instead of implying
   * the workspace lacks the phrase.
   */
  contentTruncated: boolean;
}

export interface AuditEventVO {
  id: string;
  action: AuditAction;
  actorId: string;
  actor?: UserRefVO | null;
  sourceAttribution?: SourceAttributionVO | null;
  baseId: string | null;
  recordId: string | null;
  changeRequestId: string | null;
  operationId: string | null;
  commitId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export {
  combineViewFilters,
  flattenViewFilters,
  isViewFilterGroup,
  mapViewFilters,
} from "../domains/base/types";
