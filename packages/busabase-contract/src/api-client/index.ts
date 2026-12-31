import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import type {
  AbortMultipartUploadDTO,
  AbortMultipartUploadVO,
  CompleteMultipartUploadDTO,
  ConfirmUploadDTO,
  ConfirmUploadVO,
  CreateMultipartUploadDTO,
  CreateMultipartUploadVO,
  RequestUploadUrlDTO,
  RequestUploadUrlVO,
  SignMultipartPartsDTO,
  SignMultipartPartsVO,
} from "open-domains/attachments/types";
import type { iString } from "openlib/i18n/i-string";
import type { z } from "zod";
import type { ReportableAuditAction } from "../contract/audit-actions";
import { type BusabaseContract, busabaseContract } from "../contract/busabase";
import type { NodeContentInput } from "../contract/node-content-schemas";
import type { NodeDetailVO } from "../contract/node-detail-schemas";
import type { AgentCatalogEntryVO } from "../domains/agents/types";
import type { FieldHelp } from "../domains/base/contract/base-schemas";
import type {
  groupRecordsInputSchema,
  groupRecordsResponseSchema,
  listRecordsPageInputSchema,
  listRecordsSortSchema,
} from "../domains/base/contract/record-schemas";
import type {
  InstallEventVO,
  InstallFromGithubDTO,
  InstallPlanFromGithubDTO,
  InstallPlanVO,
  InstallResultVO,
} from "../domains/install/types";
import type { CreatableNodeType } from "../domains/registry";
import type { CreatedTasksVO, CreateTasksInput } from "../domains/tasks/types";
import type { ListTemplatesDTO, TemplateCatalogVO } from "../domains/templates/types";
import type {
  AgentTaskVO,
  AssetDetailVO,
  AuditEventVO,
  BaseVO,
  ChangeRequestMergeBatchResultVO,
  ChangeRequestReviewBatchResultVO,
  ChangeRequestStatus,
  ChangeRequestVO,
  CommentCountVO,
  CommentMentionInputDTO,
  CommentSubjectType,
  CommentVO,
  DriveReadFileVO,
  DriveVO,
  ListAgentTasksDTO,
  NodeVO,
  RecordLayoutVO,
  RecordRevertPreviewVO,
  RecordVO,
  SearchResponseVO,
  SkillReadFileVO,
  SkillVO,
  UserRefVO,
  ViewConfigVO,
  ViewType,
  ViewVO,
} from "../types";

export interface BusabaseListOptions {
  limit?: number;
}

export interface BusabaseChangeRequestListOptions extends BusabaseListOptions {
  affectsNodeId?: string;
  mine?: boolean;
  status?: ChangeRequestStatus[];
}

export interface BusabaseRecordFieldTextFilter extends BusabaseListOptions {
  baseId?: string;
  fieldSlug: string;
  valueText: string;
}

export interface BusabaseSearchOptions {
  limit?: number;
  offset?: number;
  query: string;
}

export type RecordUpdateChangeRequestResult =
  | (RecordVO & { materialized: true })
  | (ChangeRequestVO & { materialized: false });

export type ViewChangeRequestResult =
  | (ViewVO & { materialized: true })
  | (ChangeRequestVO & { materialized: false });

/**
 * Every dashboard write is a two-mode button: "do it now" and "submit for
 * review". These facades take that intent as `autoMerge` and hand back whichever
 * branch of the endpoint's union actually happened, instead of pinning
 * `autoMerge: false` and then replaying approve + merge as two more round trips.
 *
 * Read `materialized` (or `status`, where the endpoint returns a plain
 * ChangeRequestVO) rather than assuming the requested mode is what happened:
 * `autoMerge: true` is not a permission override, so an actor without write on
 * the target node still gets a pending Change Request back and should be shown
 * that, not an "approve failed" error.
 */

/** The people and agents the words of a review are for. */
export interface ReviewMentions {
  mentions: CommentMentionInputDTO[];
  idempotencyKey: string;
}

export interface BusabaseDashboardApiClient {
  search: (options: BusabaseSearchOptions) => Promise<SearchResponseVO>;
  listAuditEvents: (options?: BusabaseListOptions) => Promise<AuditEventVO[]>;
  createAuditEvent: (payload: {
    action: ReportableAuditAction;
    actorId?: string;
    baseId?: string | null;
    recordId?: string | null;
    changeRequestId?: string | null;
    operationId?: string | null;
    commitId?: string | null;
    metadata?: Record<string, unknown>;
  }) => Promise<AuditEventVO>;
  listComments: (subject: {
    subjectType: CommentSubjectType;
    subjectId: string;
  }) => Promise<CommentVO[]>;
  listAgentTasks: (input?: ListAgentTasksDTO) => Promise<AgentTaskVO[]>;
  /**
   * Connectable agent backends. The `@`-mention picker needs this to offer
   * launchable Agent targets alongside members; normalize it through
   * `normalizeAgentTargets` rather than reading `connectedAgents` alone.
   */
  listAgentCatalog: () => Promise<AgentCatalogEntryVO[]>;
  /**
   * The space's member roster — who a `member` field's picker may offer. Host
   * resolved (this engine has no member table), so it is empty-but-successful
   * on a host that models no membership, and unreachable for anonymous/Embed
   * visitors (default-deny; they read people through `RecordVO.fieldUsers`).
   */
  listSpaceMembers: () => Promise<UserRefVO[]>;
  createComment: (payload: {
    authorId?: string;
    body: string;
    mentions?: CommentMentionInputDTO[];
    subjectType: CommentSubjectType;
    subjectId: string;
    replyToCommentId?: string;
    idempotencyKey?: string;
    asTask?: { dueDate?: string | null; timeZone?: string };
  }) => Promise<CommentVO>;
  updateComment: (payload: {
    commentId: string;
    body: string;
    mentions?: CommentMentionInputDTO[];
  }) => Promise<CommentVO>;
  deleteComment: (commentId: string) => Promise<{ commentId: string }>;
  resolveComment: (commentId: string) => Promise<CommentVO>;
  reopenComment: (commentId: string) => Promise<CommentVO>;
  countComments: (subject: {
    subjectType: CommentSubjectType;
    subjectId: string;
  }) => Promise<CommentCountVO>;
  /** Ask people for things, or take one on. */
  createTasks: (payload: CreateTasksInput) => Promise<CreatedTasksVO>;
  /** Members who can open this subject, i.e. who may be `@`-mentioned on it. */
  listMentionableMembers: (subject: {
    subjectType: CommentSubjectType;
    subjectId: string;
  }) => Promise<UserRefVO[]>;
  listNodes: () => Promise<NodeVO[]>;
  /**
   * Load a single node's children (used by the sidebar's lazy per-folder
   * expand once the depth-bounded eager prefetch bottoms out at a node with
   * `hasChildren: true` but no loaded `children`). `depth` controls how many
   * additional levels beneath the returned children are eagerly included.
   */
  listNodeChildren: (parentId: string, depth?: number) => Promise<NodeVO[]>;
  /**
   * Server-authoritative check: is `nodeId` a descendant of
   * `potentialAncestorId` (walks the parentId chain)? Gates cross-branch
   * drag-and-drop drops when the full tree may not be loaded client-side.
   */
  isNodeDescendant: (params: {
    nodeId: string;
    potentialAncestorId: string;
  }) => Promise<{ isDescendant: boolean }>;
  getSkill: (nodeIdOrSlug: string) => Promise<SkillVO>;
  readSkillFile: (nodeId: string, filePath: string) => Promise<SkillReadFileVO>;
  getDrive: (nodeIdOrSlug: string) => Promise<DriveVO>;
  readDriveFile: (nodeId: string, filePath: string) => Promise<DriveReadFileVO>;
  listChangeRequests: (options?: BusabaseChangeRequestListOptions) => Promise<ChangeRequestVO[]>;
  getChangeRequest: (changeRequestId: string) => Promise<ChangeRequestVO>;
  listRecords: (options?: BusabaseListOptions) => Promise<RecordVO[]>;
  getRecord: (recordId: string) => Promise<RecordVO>;
  /**
   * Batched `getRecord` (`records.getMany`, at most 100 ids). Unknown
   * or invisible ids land in `missingIds` instead of failing the call. Older
   * servers do not have it — callers fall back to `getRecord` per id.
   */
  getRecords: (recordIds: string[]) => Promise<{ records: RecordVO[]; missingIds: string[] }>;
  listRecordChangeRequests: (
    recordId: string,
    options?: { limit?: number },
  ) => Promise<ChangeRequestVO[]>;
  searchRecords: (filter: BusabaseRecordFieldTextFilter) => Promise<RecordVO[]>;
  /**
   * One numbered page of a Base, optionally narrowed by exact filters. Unlike
   * `searchRecords` (which matches a field's text EXACTLY), the filters here
   * support `contains`, which is what a lookup field's picker needs to find a
   * record by part of its name without every record being loaded client-side.
   */
  /**
   * Exact per-bucket counts, and optionally numeric aggregates, in one SQL
   * aggregate. A board column header needs the REAL total, not the number of
   * cards fetched so far — a count that climbs while you scroll is worse than
   * no count.
   *
   * Typed FROM the contract schemas rather than restated. The hand-written
   * version of this signature silently went stale the moment the endpoint grew
   * `aggregates` and an optional `fieldSlug`: it still compiled, and it still
   * described an endpoint that no longer existed.
   */
  groupRecords: (
    params: z.input<typeof groupRecordsInputSchema>,
  ) => Promise<z.infer<typeof groupRecordsResponseSchema>>;
  listRecordsPage: (params: {
    baseId: string;
    viewId?: string;
    find?: z.input<typeof listRecordsPageInputSchema>["find"];
    filters?: Array<{
      fieldSlug: string;
      fieldType?: string;
      operator: "contains" | "equals" | "not_empty" | "is_empty" | "is_true" | "is_false";
      value?: unknown;
    }>;
    /**
     * Scope to `[gte, lt)` on a date/created_time/updated_time field — real
     * UTC instants, resolved by the caller (who knows the viewer's timezone;
     * the server never does). A Calendar month grid uses this to fetch only
     * its own slice instead of the whole Base.
     */
    dateRange?: { fieldSlug: string; gte: string; lt: string };
    /** Several date fields at once, each bound optional; a timeline's period overlap. */
    dateRanges?: Array<{ fieldSlug: string; gte?: string; lt?: string }>;
    /**
     * Same one-field sort as `records.list` (number/date fields only); it
     * replaces the View's sort when `viewId` is also given.
     */
    sort?: z.input<typeof listRecordsSortSchema>;
    page?: number;
    pageSize?: number;
    /** Count `total` only this far; a Kanban column needs just `page * pageSize + 1`. */
    totalLimit?: number;
    /** `table` replaces oversized values with omission markers, as the grid's page read does. */
    listMode?: "full" | "table";
  }) => Promise<{
    records: RecordVO[];
    total: number;
    totalPages: number;
    page: number;
    /** More than 1,000,000 match: `total` is a lower bound. */
    totalCapped?: boolean;
    /** More match than the first 100,000 records page numbers reach. */
    pagesCapped?: boolean;
  }>;
  listBases: () => Promise<BaseVO[]>;
  /** One Base with its fields, by id, nodeId or slug. */
  getBase: (baseId: string) => Promise<BaseVO>;
  createBase: (payload: {
    parentNodeId?: string;
    slug: string;
    name: string;
    description?: string;
    fields: Array<{
      slug: string;
      name: iString;
      type?: BaseVO["fields"][number]["type"];
      required?: boolean;
    }>;
    // `false` skips the default "Grid view" — only when adding your own views
    // right away, since a Base must keep at least one view.
    defaultView?: boolean;
    // Review-first by default: without `autoMerge: true`, returns a pending
    // ChangeRequestVO instead of the materialized BaseVO.
    autoMerge?: boolean;
  }) => Promise<BaseVO | ChangeRequestVO>;
  createNodeChangeRequest: (payload: {
    message?: string;
    submittedBy?: string;
    autoMerge?: boolean;
    operations: Array<
      | {
          kind: "create";
          parentNodeId?: string;
          nodeType: CreatableNodeType;
          slug: string;
          name: string;
          description?: string;
          metadata?: Record<string, unknown>;
          fields?: Array<{
            slug: string;
            name: iString;
            type?: BaseVO["fields"][number]["type"];
            required?: boolean;
          }>;
        }
      | {
          kind: "rename";
          nodeId: string;
          slug?: string;
          name?: string;
          description?: string;
        }
      | { kind: "delete"; nodeId: string }
      | { kind: "restore"; nodeId: string }
    >;
  }) => Promise<ChangeRequestVO>;
  listArchivedNodes: () => Promise<NodeVO[]>;
  purgeNode: (nodeId: string) => Promise<{ purged: boolean }>;
  /**
   * Move/reorder a node — auto-merges immediately (no human review), since
   * repositioning a node in the tree is a low-risk structural tweak rather
   * than a content change. Backs the sidebar's drag-and-drop.
   */
  moveNode: (payload: {
    nodeId: string;
    parentNodeId?: string;
    position?: number;
    message?: string;
    submittedBy?: string;
  }) => Promise<ChangeRequestVO>;
  /** Shallow-merge top-level metadata keys on an active node. */
  updateNodeMetadata: (nodeId: string, metadata: Record<string, unknown>) => Promise<NodeVO>;
  /**
   * Propose (or, with `write` access and `autoMerge` not explicitly `false`,
   * immediately apply) new content for a doc/whiteboard/workflow/html node —
   * the one write endpoint for every node type that owns exactly one document.
   * Replaces the old Doc-only `docs.updateBody` / `docs.createChangeRequest`
   * pair; whiteboard/workflow/html never had a reviewed write before this.
   */
  updateNodeContent: (
    nodeId: string,
    content: NodeContentInput,
    opts?: { message?: string; submittedBy?: string; autoMerge?: boolean },
  ) => Promise<ChangeRequestVO>;
  /**
   * Toggle the current actor's favorite on a node — a true upsert-or-delete
   * against the `(nodeId, actorId)` unique pair server-side. `favorited`
   * reflects the node's new state for the acting user.
   */
  toggleNodeFavorite: (nodeId: string) => Promise<{ favorited: boolean }>;
  /** The current actor's favorited nodes (see `nodes.listFavorites`). */
  listFavoriteNodes: () => Promise<NodeVO[]>;
  listViews: (baseId: string) => Promise<ViewVO[]>;
  listRecordLayouts: (baseId: string) => Promise<RecordLayoutVO[]>;
  getRecordLayout: (baseId: string, layoutId: string) => Promise<RecordLayoutVO | null>;
  createBaseField: (
    baseId: string,
    payload: {
      name: iString;
      originViewId?: string;
      reverse?: { name: string };
      requestId?: string;
      options?: {
        help?: FieldHelp;
        ai?: {
          model?: string;
          prompt?: string;
          reviewRequired?: boolean;
          sourceFieldIds?: string[];
        };
        choices?: Array<{
          color?: string;
          id: string;
          name: string;
        }>;
        inverseFieldId?: string;
        reverseOfFieldId?: string;
        multiple?: boolean;
        targetBaseId?: string;
      };
      required?: boolean;
      slug: string;
      type?: BaseVO["fields"][number]["type"];
    },
  ) => Promise<BaseVO>;
  createFieldChangeRequest: (
    baseId: string,
    payload: {
      name: iString;
      originViewId?: string;
      reverse?: { name: string };
      requestId?: string;
      slug: string;
      type?: BaseVO["fields"][number]["type"];
      required?: boolean;
      options?: {
        help?: FieldHelp;
        ai?: {
          model?: string;
          prompt?: string;
          reviewRequired?: boolean;
          sourceFieldIds?: string[];
        };
        choices?: Array<{ color?: string; id: string; name: string }>;
        inverseFieldId?: string;
        reverseOfFieldId?: string;
        multiple?: boolean;
        targetBaseId?: string;
      };
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  createUpdateFieldChangeRequest: (
    baseId: string,
    payload: {
      fieldId: string;
      patch: {
        name?: iString;
        required?: boolean;
        help?: FieldHelp | null;
        options?: {
          help?: FieldHelp;
          ai?: {
            model?: string;
            prompt?: string;
            reviewRequired?: boolean;
            sourceFieldIds?: string[];
          };
          choices?: Array<{ color?: string; id: string; name: string }>;
          inverseFieldId?: string;
          reverseOfFieldId?: string;
          multiple?: boolean;
          targetBaseId?: string;
        };
      };
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  createReorderFieldsChangeRequest: (
    baseId: string,
    payload: {
      fieldIds: string[];
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  /**
   * Soft-delete a field, with its stored values. The undo is
   * `createRestoreFieldChangeRequest`, which the dashboard already offers — this
   * is the half that was missing, so a user could restore a field they had no
   * way to delete.
   */
  createDeleteFieldChangeRequest: (
    baseId: string,
    payload: {
      fieldId: string;
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  /**
   * Change a field's TYPE. Separate from `createUpdateFieldChangeRequest` because
   * `update`'s patch rejects `type` outright (`z.never()`): a bundled `{ type }`
   * used to be stripped silently and report success. Call
   * `previewFieldConversion` first — values that do not fit the new type are
   * dropped by the merge and are not recoverable from the change request.
   */
  createConvertFieldChangeRequest: (
    baseId: string,
    payload: {
      fieldId: string;
      name?: BaseVO["fields"][number]["name"];
      newType: BaseVO["fields"][number]["type"];
      /**
       * Only meaningful when converting INTO select/multiselect. `auto_create`
       * mints a choice for a value that has none; `null_on_missing` drops it.
       * Must match whatever the preview was run with, or the preview is a lie.
       */
      selectChoiceMode?: "auto_create" | "null_on_missing";
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  // These used to type `autoMerge` as `false` and promise a plain ChangeRequestVO
  // — honest only on the review-first branch — which forced the "create the view
  // now" affordance to approve + merge in two extra round trips. They take the
  // full tri-state and return the union instead.
  createViewChangeRequest: (
    baseId: string,
    payload: {
      config?: ViewConfigVO;
      description?: string;
      message?: string;
      name: string;
      slug: string;
      submittedBy?: string;
      type?: ViewType;
      autoMerge?: boolean;
    },
  ) => Promise<ViewChangeRequestResult>;
  createUpdateViewChangeRequest: (
    viewId: string,
    payload: {
      config?: Partial<ViewConfigVO>;
      description?: string;
      message?: string;
      name?: string;
      /** Move to this 0-based index among the Base's active views (shared order). */
      position?: number;
      submittedBy?: string;
      type?: ViewType;
      autoMerge?: boolean;
    },
  ) => Promise<ViewChangeRequestResult>;
  createDeleteViewChangeRequest: (viewId: string) => Promise<ChangeRequestVO>;
  approveChangeRequest: (
    changeRequestId: string,
    reason?: string,
    naming?: ReviewMentions,
  ) => Promise<ChangeRequestVO>;
  rejectChangeRequest: (
    changeRequestId: string,
    reason?: string,
    naming?: ReviewMentions,
  ) => Promise<ChangeRequestVO>;
  closeChangeRequest: (changeRequestId: string, reason?: string) => Promise<ChangeRequestVO>;
  reviewChangeRequestsMany: (
    changeRequestIds: string[],
    verdict: "approved" | "rejected",
    reason?: string,
  ) => Promise<ChangeRequestReviewBatchResultVO>;
  mergeChangeRequestsMany: (changeRequestIds: string[]) => Promise<ChangeRequestMergeBatchResultVO>;
  reviseOperation: (
    operationId: string,
    payload: { fields: Record<string, unknown>; message?: string; author?: string },
  ) => Promise<ChangeRequestVO>;
  createChangeRequest: (
    baseId: string,
    payload: {
      fields: Record<string, unknown>;
      message?: string;
      submittedBy?: string;
      autoMerge?: boolean;
    },
  ) => Promise<RecordUpdateChangeRequestResult>;
  createUpdateChangeRequest: (
    recordId: string,
    payload: {
      fields: Record<string, unknown>;
      message?: string;
      author?: string;
      autoMerge?: boolean;
      baseCommitId?: string;
    },
  ) => Promise<RecordUpdateChangeRequestResult>;
  /**
   * Archive a record. `autoMerge: true` asks the server to apply it in ONE call
   * (it still lands as a pending Change Request if the caller lacks write on the
   * Base's node — the flag is not a permission override), `false` always leaves
   * it for review. Check `materialized` on the result to see which happened;
   * the same union `createUpdateChangeRequest` already returns.
   */
  createDeleteChangeRequest: (
    recordId: string,
    options?: { autoMerge?: boolean },
  ) => Promise<RecordUpdateChangeRequestResult>;
  mergeChangeRequest: (
    changeRequestId: string,
  ) => Promise<{ changeRequest: ChangeRequestVO; record: RecordVO | null; view: ViewVO | null }>;
  /**
   * Propose N new records as ONE change request — one review, one merge, one
   * atomic write. The alternative the dashboard used before this existed was N
   * serial single-record calls, which can (and does) fail halfway and leave the
   * import half-applied.
   *
   * `idempotencyKey` is scoped per base + submitter: retrying with the same key
   * returns the first call's change request instead of duplicating the rows.
   */
  createBulkRecordChangeRequest: (
    baseId: string,
    payload: {
      records: Array<Record<string, unknown>>;
      message?: string;
      submittedBy?: string;
      idempotencyKey?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  /**
   * Patch N existing records as ONE atomic change request. Each `fields` object
   * is a PARTIAL patch — an omitted key keeps its current value, an explicit
   * `null` clears it — so a bulk edit only has to carry the fields the user
   * actually touched.
   *
   * Pin `baseCommitId` per row (it is on `RecordVO.headCommitId`). It turns the
   * merge into a real three-way merge: a concurrent edit to a DIFFERENT field
   * merges cleanly, and a genuinely conflicting one is refused by name instead
   * of being blindly overwritten.
   */
  createBulkUpdateRecordChangeRequest: (
    baseId: string,
    payload: {
      updates: Array<{
        recordId: string;
        fields: Record<string, unknown>;
        baseCommitId?: string;
        message?: string;
      }>;
      message?: string;
      submittedBy?: string;
      idempotencyKey?: string;
      autoMerge?: boolean;
    },
  ) => Promise<ChangeRequestVO>;
  createAssetUploadUrl: (input: RequestUploadUrlDTO) => Promise<RequestUploadUrlVO>;
  confirmAsset: (input: ConfirmUploadDTO) => Promise<ConfirmUploadVO>;
  createAssetMultipartUpload: (input: CreateMultipartUploadDTO) => Promise<CreateMultipartUploadVO>;
  signAssetMultipartParts: (input: SignMultipartPartsDTO) => Promise<SignMultipartPartsVO>;
  completeAssetMultipartUpload: (input: CompleteMultipartUploadDTO) => Promise<ConfirmUploadVO>;
  abortAssetMultipartUpload: (input: AbortMultipartUploadDTO) => Promise<AbortMultipartUploadVO>;
  updateAssetMetadata: (input: {
    assetId: string;
    metadata: Record<string, unknown>;
    mode?: "merge" | "replace";
  }) => Promise<AssetDetailVO>;
  createRestoreBaseChangeRequest: (
    baseId: string,
    payload: { submittedBy?: string; message?: string; autoMerge?: boolean },
  ) => Promise<ChangeRequestVO>;
  createRestoreFieldChangeRequest: (
    baseId: string,
    payload: { fieldId: string; submittedBy?: string; message?: string; autoMerge?: boolean },
  ) => Promise<ChangeRequestVO>;
  listArchivedViews: (baseId: string) => Promise<ViewVO[]>;
  listArchivedRecords: (baseId: string) => Promise<RecordVO[]>;
  createRestoreViewChangeRequest: (
    viewId: string,
    payload: { submittedBy?: string; message?: string; autoMerge?: boolean },
  ) => Promise<ViewChangeRequestResult>;
  createRestoreRecordChangeRequest: (
    recordId: string,
    payload: { submittedBy?: string; message?: string; autoMerge?: boolean },
  ) => Promise<RecordUpdateChangeRequestResult>;
  /**
   * What rolling a record back to before one of its change requests would do —
   * the undone change requests, each field set back, and pending ones left
   * alone. Read-only; throws (409, naming the field) when it is not possible.
   */
  previewRecordRevert: (
    recordId: string,
    toBeforeChangeRequestId: string,
  ) => Promise<RecordRevertPreviewVO>;
  /**
   * Submit that revert as one new change request. Same review gate as any
   * record edit: it lands immediately with write access, otherwise it waits.
   */
  createRevertRecordChangeRequest: (
    recordId: string,
    payload: {
      toBeforeChangeRequestId: string;
      /** From the preview; a changed record is then refused (409 `plan_changed`). */
      expectedPlanFingerprint?: string;
      submittedBy?: string;
      message?: string;
      autoMerge?: boolean;
    },
  ) => Promise<RecordUpdateChangeRequestResult>;
  /**
   * Dry-run "Install from GitHub" — the server fetches the repo, validates the
   * package and reports what it *would* create. Creates nothing. Space
   * owner/admin only (a package can carry skills and AirApps, i.e. code this
   * space's agents will execute), so a member gets a FORBIDDEN here.
   */
  planInstallFromGithub: (input: InstallPlanFromGithubDTO) => Promise<InstallPlanVO>;
  /** Performs the install planned by `planInstallFromGithub`. Same admin gate. */
  installFromGithub: (input: InstallFromGithubDTO) => Promise<InstallResultVO>;
  /**
   * The same install, reporting progress as it runs. Same admin gate.
   *
   * Preferred for anything with a user waiting at it: an install is long enough
   * that a single silent response gets closed by a proxy in front of the app,
   * and long enough that the person deserves to see which pass it is on.
   */
  installFromGithubStream: (input: InstallFromGithubDTO) => Promise<AsyncIterable<InstallEventVO>>;
  /**
   * The Template Center catalog. Unguarded — it lists public repositories and
   * says nothing about this workspace, so a member who cannot install can still
   * browse. The gate stays on the two install calls above.
   */
  listTemplates: (input?: ListTemplatesDTO) => Promise<TemplateCatalogVO>;
}

function getBaseUrl() {
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return "http://localhost:3000";
}

export const resolveApiUrl = (apiBasePath: string) => {
  if (/^https?:\/\//.test(apiBasePath)) {
    return apiBasePath;
  }
  return `${getBaseUrl()}${apiBasePath}`;
};

// Uses plain POST for every call (not `inferRPCMethodFromContractRouter`): the
// server's /api/rpc handler is oRPC's `RPCHandler`, which is POST-only and does
// not honor the contract's `.route({ method })` metadata, so sending the
// contract-declared REST details are irrelevant here; every RPC call is POST.
export const createBusabaseORPCClient = (
  apiBasePath = "/api/rpc",
  opts?: {
    headers?:
      | Record<string, string>
      | (() => Record<string, string> | Promise<Record<string, string>>);
    /** Optional transport override for host-specific response handling. */
    fetch?: NonNullable<ConstructorParameters<typeof RPCLink>[0]["fetch"]>;
  },
): ContractRouterClient<BusabaseContract> => {
  const link = new RPCLink({
    url: resolveApiUrl(apiBasePath),
    headers: async () =>
      (typeof opts?.headers === "function" ? await opts.headers() : opts?.headers) ?? {},
    ...(opts?.fetch ? { fetch: opts.fetch } : {}),
  });

  return createORPCClient(link);
};

export const createBusabaseOpenApiClient = (options: {
  baseUrl: string;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
}): ContractRouterClient<BusabaseContract> => {
  const link = new OpenAPILink(busabaseContract, {
    url: options.baseUrl.replace(/\/+$/, ""),
    headers: async () =>
      (typeof options.headers === "function" ? await options.headers() : options.headers) ?? {},
  });

  return createORPCClient(link);
};

/**
 * Narrows a discriminated `NodeDetailVO` back to the file-tree branch this
 * facade's `getSkill`/`getDrive` promise. The server already refuses a
 * mismatched `type`, so this only ever fires if the two drift apart — and when
 * it does it must be a clear error, never a silently mis-shaped object handed
 * to a caller that will read `.files` off it.
 */
const assertFileTreeDetail = <T extends "skill" | "drive">(
  detail: { type: string },
  expected: T,
  nodeIdOrSlug: string,
): Extract<NodeDetailVO, { type: T }> => {
  if (detail.type !== expected) {
    throw new Error(`Expected a ${expected} node, got "${detail.type}": ${nodeIdOrSlug}`);
  }
  return detail as Extract<NodeDetailVO, { type: T }>;
};

const batchItemError = (result: { error?: string; code?: string; data?: unknown } | undefined) =>
  Object.assign(new Error(result?.error ?? "Change request action returned no result"), {
    ...(result?.code ? { code: result.code } : {}),
    ...(result?.data === undefined ? {} : { data: result.data }),
  });

export const createBusabaseRestApiClient = (
  apiBasePath = "/api/v1",
  opts?: {
    headers?:
      | Record<string, string>
      | (() => Record<string, string> | Promise<Record<string, string>>);
    /** Optional transport override for host-specific response handling. */
    fetch?: NonNullable<ConstructorParameters<typeof RPCLink>[0]["fetch"]>;
  },
): BusabaseDashboardApiClient => {
  const rpcPath = apiBasePath.endsWith("/v1")
    ? `${apiBasePath.slice(0, -"/v1".length)}/rpc`
    : apiBasePath;
  const client = createBusabaseORPCClient(rpcPath, opts);

  return {
    search: (options) => client.search(options),
    listAuditEvents: (options) => client.auditEvents.list(options ?? {}),
    createAuditEvent: (payload) => client.auditEvents.create(payload),
    listComments: (subject) => client.comments.list(subject),
    listAgentTasks: (input) => client.agent.listTasks(input ?? {}),
    listAgentCatalog: () => client.agents.catalog({}),
    listSpaceMembers: () => client.spaces.members({}),
    createComment: (payload) => client.comments.create(payload),
    updateComment: (payload) => client.comments.update(payload),
    deleteComment: (commentId) => client.comments.delete({ commentId }),
    resolveComment: (commentId) => client.comments.resolve({ commentId }),
    reopenComment: (commentId) => client.comments.reopen({ commentId }),
    countComments: (subject) => client.comments.count(subject),
    createTasks: (payload) => client.tasks.create(payload),
    listMentionableMembers: (subject) => client.comments.mentionable(subject),
    listNodes: () => client.nodes.list(),
    listNodeChildren: (parentId, depth) => client.nodes.list({ parentId, depth }),
    isNodeDescendant: (params) => client.nodes.isDescendant(params),
    listArchivedNodes: () => client.nodes.list({ status: "archived" }),
    purgeNode: (nodeId) => client.nodes.purge({ nodeId }),
    moveNode: (payload) => client.nodes.move(payload),
    updateNodeMetadata: (nodeId, metadata) => client.nodes.updateMetadata({ nodeId, metadata }),
    updateNodeContent: (nodeId, content, opts) =>
      client.nodes.updateContent({ nodeId, content, ...opts }),
    toggleNodeFavorite: (nodeId) => client.nodes.toggleFavorite({ nodeId }),
    listFavoriteNodes: () => client.nodes.listFavorites(),
    // Reads through the unified Node detail route (`fileTrees.get` is retired).
    // The `type` hint both disambiguates a slug and narrows the discriminated
    // NodeDetailVO back to the file-tree shape this facade promises.
    getSkill: async (nodeIdOrSlug) => {
      const detail = await client.nodes.get({ nodeId: nodeIdOrSlug, type: "skill" });
      return assertFileTreeDetail(detail, "skill", nodeIdOrSlug);
    },
    readSkillFile: (nodeId, filePath) =>
      client.fileTrees.readFile({ nodeId, filePath, type: "skill" }),
    getDrive: async (nodeIdOrSlug) => {
      const detail = await client.nodes.get({ nodeId: nodeIdOrSlug, type: "drive" });
      return assertFileTreeDetail(detail, "drive", nodeIdOrSlug);
    },
    readDriveFile: (nodeId, filePath) =>
      client.fileTrees.readFile({ nodeId, filePath, type: "drive" }),
    listChangeRequests: async (options) =>
      (await client.changeRequests.list(options ?? {})).changeRequests,
    getChangeRequest: (changeRequestId) => client.changeRequests.get({ changeRequestId }),
    listRecords: async (options) => (await client.records.list(options ?? {})).records,
    getRecord: (recordId) => client.records.get({ recordId }),
    getRecords: (recordIds) => client.records.getMany({ recordIds }),
    listRecordChangeRequests: (recordId, options) =>
      client.records.listChangeRequests({ recordId, ...options }),
    searchRecords: (filter) => client.records.search(filter),
    groupRecords: (params) => client.records.groupBy(params),
    listRecordsPage: (params) => client.records.listPage(params),
    listBases: () => client.bases.list({}),
    getBase: (baseId) => client.bases.get({ baseId }),
    createBase: (payload) => client.bases.create(payload),
    createNodeChangeRequest: (payload) => client.nodes.createChangeRequest(payload),
    listViews: (baseId) => client.bases.listViews({ baseId, status: "active" }),
    listRecordLayouts: (baseId) => client.bases.listRecordLayouts({ baseId }),
    getRecordLayout: (baseId, layoutId) => client.bases.getRecordLayout({ baseId, layoutId }),
    createBaseField: (baseId, payload) => client.bases.createField({ baseId, ...payload }),
    createFieldChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "create", ...payload }),
    createUpdateFieldChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "update", ...payload }),
    createReorderFieldsChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "reorder", ...payload }),
    createDeleteFieldChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "delete", ...payload }),
    // `convert` is its own operation, never folded into `update`: the update
    // patch declares `type` as `z.never()` precisely so a bundled type change
    // can no longer be stripped silently and reported as success.
    createConvertFieldChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "convert", ...payload }),
    // create/update forward the caller's intent and return the union; only
    // `createDeleteViewChangeRequest` below still pins `autoMerge: false`, and
    // that one is deliberate — deleting a view has no "do it now" affordance in
    // the dashboard at all, it always routes the user to `/inbox/{cr.id}`, so a
    // materialized ViewVO would have nowhere to go.
    createViewChangeRequest: (baseId, payload) =>
      client.views.changeRequest({ baseId, operation: "create", ...payload }),
    createUpdateViewChangeRequest: (viewId, payload) =>
      client.views.changeRequest({ viewId, operation: "update", ...payload }),
    createDeleteViewChangeRequest: (viewId) =>
      client.views.changeRequest({
        viewId,
        operation: "delete",
        autoMerge: false,
      }) as Promise<ChangeRequestVO>,
    approveChangeRequest: async (changeRequestId, reason, naming) => {
      const { results } = await client.changeRequests.review(
        reason
          ? { changeRequestIds: [changeRequestId], reason, verdict: "approved", ...naming }
          : { changeRequestIds: [changeRequestId], verdict: "approved" },
      );
      const result = results[0];
      if (!result?.ok) throw batchItemError(result);
      return result.changeRequest;
    },
    rejectChangeRequest: async (
      changeRequestId,
      reason = "Requested changes from Busabase dashboard",
      naming,
    ) => {
      const { results } = await client.changeRequests.review({
        changeRequestIds: [changeRequestId],
        reason,
        verdict: "rejected",
        ...naming,
      });
      const result = results[0];
      if (!result?.ok) throw batchItemError(result);
      return result.changeRequest;
    },
    closeChangeRequest: (changeRequestId, reason) =>
      client.changeRequests.close(reason ? { changeRequestId, reason } : { changeRequestId }),
    reviewChangeRequestsMany: (changeRequestIds, verdict, reason) =>
      client.changeRequests.review(
        reason ? { changeRequestIds, verdict, reason } : { changeRequestIds, verdict },
      ),
    mergeChangeRequestsMany: (changeRequestIds) =>
      client.changeRequests.merge({ changeRequestIds }),
    reviseOperation: (operationId, payload) =>
      client.operations.revise({ operationId, ...payload }),
    createChangeRequest: (baseId, payload) =>
      client.bases.createChangeRequest({ baseId, ...payload }),
    createUpdateChangeRequest: (recordId, payload) =>
      client.records.changeRequest({ recordId, operation: "update", ...payload }),
    // Tri-state forwarded, never defaulted: the dashboard's delete is a TWO-mode
    // button ("delete now" / "request review") and which one the user pressed —
    // not their permission level — is what decides. Passing the flag explicitly
    // keeps that true while collapsing "delete now" from create-CR + approve +
    // merge (two round trips, 2N for a bulk delete) down to one call.
    createDeleteChangeRequest: (recordId, options) =>
      client.records.changeRequest({
        recordId,
        operation: "delete",
        deleteMode: "archive",
        ...(options?.autoMerge === undefined ? {} : { autoMerge: options.autoMerge }),
      }),
    mergeChangeRequest: async (changeRequestId) => {
      const { results } = await client.changeRequests.merge({
        changeRequestIds: [changeRequestId],
      });
      const result = results[0];
      if (!result?.ok) throw batchItemError(result);
      return {
        changeRequest: result.changeRequest,
        record: result.record,
        view: result.view,
      };
    },
    createBulkRecordChangeRequest: (baseId, payload) =>
      client.bases.createBulkChangeRequest({ baseId, ...payload }),
    createBulkUpdateRecordChangeRequest: (baseId, payload) =>
      client.bases.createBulkUpdateChangeRequest({ baseId, ...payload }),
    createAssetUploadUrl: (input) => client.assets.createUploadUrl(input),
    confirmAsset: (input) => client.assets.confirm(input),
    createAssetMultipartUpload: (input) => client.assets.createMultipartUpload(input),
    signAssetMultipartParts: (input) => client.assets.signMultipartParts(input),
    completeAssetMultipartUpload: (input) => client.assets.completeMultipartUpload(input),
    abortAssetMultipartUpload: (input) => client.assets.abortMultipartUpload(input),
    updateAssetMetadata: (input) => client.assets.updateMetadata(input),
    createRestoreBaseChangeRequest: (baseId, payload) =>
      client.bases.lifecycleChangeRequest({ baseId, operation: "restore", ...payload }),
    createRestoreFieldChangeRequest: (baseId, payload) =>
      client.bases.fieldChangeRequest({ baseId, operation: "restore", ...payload }),
    listArchivedViews: (baseId) => client.bases.listViews({ baseId, status: "archived" }),
    listArchivedRecords: async (baseId) =>
      (await client.records.list({ baseId, status: "archived" })).records,
    createRestoreViewChangeRequest: (viewId, payload) =>
      client.views.changeRequest({ viewId, operation: "restore", ...payload }),
    // Was `async` with a `throw` on the materialized branch, which is what broke
    // the dashboard's Restore button once record restore became permission-aware:
    // the endpoint restored the record and the facade then threw on the way back.
    createRestoreRecordChangeRequest: (recordId, payload) =>
      client.records.changeRequest({ recordId, operation: "restore", ...payload }),
    previewRecordRevert: (recordId, toBeforeChangeRequestId) =>
      client.records.revertPreview({ recordId, toBeforeChangeRequestId }),
    createRevertRecordChangeRequest: (recordId, payload) =>
      client.records.changeRequest({ recordId, operation: "revert", ...payload }),
    planInstallFromGithub: (input) => client.install.planFromGithub(input),
    installFromGithub: (input) => client.install.fromGithub(input),
    installFromGithubStream: (input) => client.install.fromGithubStream(input),
    listTemplates: (input) => client.templates.list(input ?? {}),
  };
};
