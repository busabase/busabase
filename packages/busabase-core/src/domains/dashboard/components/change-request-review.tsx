import { useQuery } from "@tanstack/react-query";
import type { BusabaseDashboardApiClient } from "busabase-contract/api-client";
import type {
  AuditEventVO,
  ChangeRequestVO,
  CommentMentionInputDTO,
  FieldType,
  OperationVO,
  ReviewVO,
} from "busabase-contract/types";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  Loader2,
  PencilLine,
  Sparkles,
  X,
} from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { taskMessages } from "../../../i18n/tasks";
import {
  hasAgentMention,
  isSaidInComment,
  trimmedSubmission,
} from "../../../logic/comment-mentions";
import { isPeopleFieldType } from "../../base/field-types";
import { PreparedForTask, WaitsForTheirOk, YourOk } from "../../tasks/components/draft-review";
import {
  changeRequestStatusLabel,
  getChangeRequestBrief,
  getChangeRequestMessage,
  getChangeRequestReviewMessage,
  getChangeRequestRiskHints,
  getChangeRequestScopeHref,
  getChangeRequestScopeName,
  getChangeRequestTitle,
  getOperationImpact,
  getOperationLabel,
  getOperationMessage,
  getOperationTargetHref,
  getOperationTargetLabel,
  getOperationTitle,
  getPeopleOnChangeRequest,
  getRestoredSlugChanges,
  operationMeta,
  statusTone,
} from "../helpers/change-request";
import { type CommentsClient, commentsOn } from "../helpers/comments-client";
import { formatDetailTime, formatUserRefLabel } from "../helpers/format";
import { getOperationPillClass } from "../helpers/operation-tone";
import { resolveSubmissionIdentity } from "../helpers/source-attribution";
import { useDashboardOrpc } from "../orpc-context";
import { useIsAnonymousVisitor } from "../visitor-context";
import { SubjectCommentThread } from "./comments";
import { FieldConversionPreview } from "./field-conversion-preview";
import { UserRefButton } from "./identity";
import { memberUserMap, useSpaceMemberRoster } from "./member-field";
import { useMentionComposer } from "./mention-picker";
import { AgentStartsHint, MentionTextarea } from "./mention-textarea";
import { OperationFieldChanges } from "./operation-diff";
import { isChangeRequestRevisable, OperationReviseForm } from "./operation-revise";
import { PlaybookChip } from "./playbook-chip";
import {
  BackLink,
  BusabaseSidePanel,
  EmptyState,
  RailToggleButton,
  SidebarPanel,
  SidebarRow,
} from "./primitives";
import { ChangeReviewer } from "./reviewer-field";
import { RichText } from "./rich-text";
import { SourceAttributionInline } from "./source-attribution";
import { INACTIVE_VIEW_CONTROL_CLASS_NAME } from "./view-control-styles";

export function ReviewConflictPanel({ message }: { message: string }) {
  const messages = useCoreI18n();

  return (
    <div className="border-rejected/35 border-b bg-rejected/17 px-4 py-3 text-rejected-strong dark:text-rejected-soft">
      <div className="mx-auto flex max-w-6xl flex-col gap-1.5 text-sm">
        <div className="font-semibold">{messages.review.mergeNeedsReview}</div>
        <div className="leading-6">{fmt(messages.review.mergeNeedsReviewBody, { message })}</div>
      </div>
    </div>
  );
}

/** Conflict detail persisted to `mergeSummary.conflict` when a merge is refused. */
export interface ChangeRequestConflict {
  recordId: string | null;
  fields: string[];
  detectedAt?: string;
  /**
   * Why the merge was refused. Absent for the original 3-way field conflict
   * (which predates this field, so old rows have no reason and must keep
   * rendering as a field conflict). `record_archived` / `record_deleted` mean
   * the row an operation pinned went away while the CR waited.
   */
  reason?: string;
}

export const getChangeRequestConflict = (
  changeRequest: ChangeRequestVO,
): ChangeRequestConflict | null => {
  const summary = changeRequest.mergeSummary as
    | {
        conflict?: {
          recordId?: string | null;
          fields?: unknown;
          detectedAt?: string;
          reason?: string;
        };
      }
    | undefined;
  const conflict = summary?.conflict;
  if (!conflict) {
    return null;
  }
  const fields = Array.isArray(conflict.fields)
    ? conflict.fields.filter((field): field is string => typeof field === "string")
    : [];
  return {
    recordId: conflict.recordId ?? null,
    fields,
    detectedAt: conflict.detectedAt,
    reason: typeof conflict.reason === "string" ? conflict.reason : undefined,
  };
};

/** The stale-target reasons, which get their own banner and their own exit. */
const STALE_TARGET_REASONS = new Set(["record_archived", "record_deleted"]);

/**
 * Conflict banner shown on a `conflict` CR. The different causes have different exits:
 *  - STALE LAYOUT — a fresh proposal must target the latest layout and schema.
 *
 *  - FIELD CONFLICT — names the colliding fields, and points at revise (which
 *    re-baselines the operation) or close.
 *  - STALE TARGET — names the ROW that was archived or deleted underneath the
 *    change request. Revise is deliberately NOT offered here: it revises an
 *    operation's fields, and there is no way to drop an operation from a batch,
 *    so the honest exit is close-and-resubmit. Naming the row is the whole
 *    point — in a bulk change request the old message ("Cannot update an
 *    archived record") identified none of the N rows on screen.
 */
export function ConflictDiffPanel({ changeRequest }: { changeRequest: ChangeRequestVO }) {
  const messages = useCoreI18n();
  const conflict = getChangeRequestConflict(changeRequest);
  if (changeRequest.status !== "conflict") {
    return null;
  }

  const staleLayout = conflict?.reason === "record_layout_changed";
  if (conflict?.reason && STALE_TARGET_REASONS.has(conflict.reason)) {
    // Resolve the row through the SAME helper the operation list above uses, so
    // the banner and the list call the row by the same name.
    const operation = changeRequest.operations.find(
      (candidate) => candidate.targetRecordId === conflict.recordId,
    );
    const rowLabel = operation
      ? getOperationTitle(operation, changeRequest.base, messages, changeRequest.node)
      : messages.review.staleTargetUnknownRow;
    return (
      <section className="mt-5 max-w-4xl rounded-lg border border-rejected/35 bg-rejected/17 px-4 py-3 text-rejected-strong dark:text-rejected-soft">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <X size={15} />
          {conflict.reason === "record_deleted"
            ? messages.review.staleTargetDeletedTitle
            : messages.review.staleTargetArchivedTitle}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-rejected-strong/80 dark:text-rejected-soft/80">
            {messages.review.staleTargetRow}
          </span>
          <span className="rounded-md border border-rejected/35 bg-rejected/17 px-2 py-0.5 font-medium">
            {rowLabel}
          </span>
        </div>
        <p className="mt-2 text-xs leading-5">{messages.review.staleTargetHint}</p>
      </section>
    );
  }

  return (
    <section className="mt-5 max-w-4xl rounded-lg border border-rejected/35 bg-rejected/17 px-4 py-3 text-rejected-strong dark:text-rejected-soft">
      <div className="flex items-center gap-2 font-semibold text-sm">
        <X size={15} />
        {staleLayout ? messages.review.layoutConflictTitle : messages.review.mergeConflictTitle}
      </div>
      {conflict && conflict.fields.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-rejected-strong/80 dark:text-rejected-soft/80">
            {messages.review.conflictingFields}
          </span>
          {conflict.fields.map((field) => (
            <span
              className="rounded-md border border-rejected/35 bg-rejected/17 px-2 py-0.5 font-medium"
              key={field}
            >
              {field}
            </span>
          ))}
        </div>
      ) : null}
      <p className="mt-2 text-xs leading-5">
        {staleLayout ? messages.review.layoutConflictHint : messages.review.conflictResolveHint}
      </p>
    </section>
  );
}

/**
 * Shown on a merged restore whose items came back under a new slug. Without it
 * the history only says "restored", and nothing tells the reader that the old
 * slug — in a link, a bookmark, an agent's prompt — now opens a different item.
 */
export function RestoredSlugChangesPanel({ changeRequest }: { changeRequest: ChangeRequestVO }) {
  const messages = useCoreI18n();
  const changes = getRestoredSlugChanges(changeRequest);
  if (changes.length === 0) {
    return null;
  }
  return (
    <section className="mt-5 max-w-4xl rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm">
      <div className="font-semibold">{messages.review.restoredSlugChangesTitle}</div>
      <ul className="mt-2 space-y-1.5 text-xs">
        {changes.map((change) => (
          <li className="flex flex-wrap items-center gap-1.5" key={change.nodeId}>
            <span className="font-medium">{change.name}</span>
            <code className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono">
              {change.fromSlug}
            </code>
            <span aria-hidden="true" className="text-muted-foreground">
              →
            </span>
            <code className="rounded-md border border-border bg-card px-1.5 py-0.5 font-mono">
              {change.toSlug}
            </code>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-muted-foreground text-xs leading-5">
        {messages.review.restoredSlugChangesHint}
      </p>
    </section>
  );
}

export const getLatestReview = (changeRequest: ChangeRequestVO): ReviewVO | null =>
  changeRequest.reviews.length > 0
    ? changeRequest.reviews.reduce((latest, review) =>
        review.createdAt > latest.createdAt ? review : latest,
      )
    : null;

export const operationChangedSinceReview = (
  changeRequest: ChangeRequestVO,
  operation: OperationVO,
) => {
  const latest = getLatestReview(changeRequest);
  if (!latest) {
    return false;
  }
  const reviewedHead = latest.visibleOperationHeads[operation.id];
  return Boolean(reviewedHead) && reviewedHead !== operation.headCommitId;
};

/**
 * Statuses where a merge can still happen, and therefore where a fresh dry run
 * still means something. `approved` is in the list on purpose: approving does
 * not merge, so the Merge button is still there, and that gap is exactly where
 * the column can move underneath the approver. On a merged/rejected/abandoned
 * change request a re-run would either describe a conversion that already
 * happened or fail outright, so the stored operation is shown alone instead.
 */
const CONVERT_PREVIEW_STATUSES: readonly string[] = [
  "in_review",
  "changes_requested",
  "approved",
  "conflict",
];

interface ReviewConversionQueryState {
  data?: Parameters<typeof FieldConversionPreview>[0]["preview"]["data"];
  error: unknown;
  isFetching: boolean;
  isPending: boolean;
}

/**
 * Never present cached conversion damage as the review-time answer while the
 * mandatory refetch is still running. TanStack keeps old `data` during a
 * refetch, so checking only `isPending` would render that old count with a
 * "checked just now" label until the network response arrived.
 */
export const reviewConversionPreviewState = (query: ReviewConversionQueryState) => {
  const isRefreshing = query.isPending || query.isFetching;
  return {
    preview: {
      data: isRefreshing ? undefined : query.data,
      error: isRefreshing ? null : query.error,
      isPending: isRefreshing,
    },
    checkedNow: !isRefreshing && !query.error && Boolean(query.data),
  };
};

/**
 * What the pending convert will do to the stored values — computed NOW, not at
 * submit time.
 *
 * Nothing locks the column between submit and merge: another member or an agent
 * can keep writing to it while the change request waits in the inbox. So the
 * approver gets the same sentence the submitter read ("N values will be
 * cleared") re-derived against today's data, from the operation's OWN
 * `selectChoiceMode` — under `auto_create` a value with no matching choice mints
 * one, under `null_on_missing` the same value is dropped, and guessing the
 * default would model a conversion that is not the one about to merge.
 */
function ConvertFieldImpact({
  changeRequest,
  operation,
}: {
  changeRequest: ChangeRequestVO;
  operation: OperationVO;
}) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  // A host that never wired `orpc` (mobile WebView, SSR) simply does not offer
  // the dry run, the same graceful degradation the shell's other orpc-gated
  // actions use.
  const orpc = useDashboardOrpc();
  const payload = operation.headCommit.payload as {
    fieldId?: unknown;
    newType?: unknown;
    selectChoiceMode?: unknown;
    slug?: unknown;
  };
  const baseId = changeRequest.baseId ?? operation.baseId ?? "";
  const fieldId = typeof payload.fieldId === "string" ? payload.fieldId : "";
  const newType = typeof payload.newType === "string" ? (payload.newType as FieldType) : null;
  const selectChoiceMode =
    payload.selectChoiceMode === "auto_create" ? "auto_create" : "null_on_missing";
  const enabled = Boolean(
    orpc &&
      !isAnonymous &&
      baseId &&
      fieldId &&
      newType &&
      CONVERT_PREVIEW_STATUSES.includes(changeRequest.status),
  );
  // Built only when the dry run is actually wanted — a merged/rejected change
  // request must not even describe a query, let alone run one. The inert branch
  // keeps the hook order stable (this is still a hook call either way).
  const previewOptions =
    orpc && enabled
      ? orpc.bases.previewFieldConversion.queryOptions({
          input: { baseId, fieldId, newType: newType ?? "text", selectChoiceMode },
        })
      : { queryKey: ["busabase", "field-conversion-preview", "disabled"], queryFn: () => null };
  const previewQuery = useQuery({
    ...previewOptions,
    enabled,
    // `refetchOnMount: "always"` is the whole point of this panel: a cached
    // answer from when the change request was submitted is precisely the stale
    // number the approver must not be shown. `retry: false` keeps a genuine
    // failure (field already converted, deleted, no longer convertible) visible
    // instead of spinning — an empty panel reading "0 values" is the dangerous
    // way to fail here.
    refetchOnMount: "always",
    retry: false,
  });
  const freshPreview = reviewConversionPreviewState(previewQuery);

  if (!enabled) {
    return null;
  }

  const field = (changeRequest.base?.fields ?? []).find(
    (candidate) => candidate.id === fieldId || candidate.slug === payload.slug,
  );

  return (
    <div className="mt-4" data-testid="convert-field-impact">
      <FieldConversionPreview field={field} preview={freshPreview.preview} />
      {freshPreview.checkedNow ? (
        <p className="mt-1.5 text-muted-foreground text-xs">
          {messages.review.conversionCheckedNow}
        </p>
      ) : null}
    </div>
  );
}

export function OperationReviewSection({
  changeRequest,
  client,
  defaultOpen,
  onRevised,
  operation,
  readOnly = false,
}: {
  changeRequest: ChangeRequestVO;
  client: BusabaseDashboardApiClient;
  defaultOpen: boolean;
  onRevised?: () => void | Promise<void>;
  operation: OperationVO;
  readOnly?: boolean;
}) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(false);
  const meta = operationMeta[operation.operation];
  const changedSinceReview = operationChangedSinceReview(changeRequest, operation);
  const targetHref = getOperationTargetHref(changeRequest, operation);
  // An anonymous visitor may hold `submit` on a public share (enough to OPEN a
  // change request) but never enough to re-author someone else's operation.
  const canRevise =
    !readOnly &&
    !isAnonymous &&
    !operation.operation.startsWith("record_layout_") &&
    isChangeRequestRevisable(changeRequest);
  // A proposed `member` value has no record behind it yet, so the diff resolves
  // people from the REVIEWER's own roster. Fetched only when this operation's
  // Base actually has a people-typed field and this section is open — a reviewer
  // reading a doc rename should not trigger a member lookup. One cached call
  // serves every operation on the page (shared query key).
  const hasPeopleField = (changeRequest.base?.fields ?? []).some((field) =>
    isPeopleFieldType(field.type),
  );
  const rosterQuery = useSpaceMemberRoster(client, {
    enabled: open && !isAnonymous && hasPeopleField,
  });
  const diffFieldUsers = useMemo(
    () => memberUserMap(undefined, rosterQuery.data),
    [rosterQuery.data],
  );

  return (
    <div className="scroll-mt-20 border-b last:border-b-0" id={`op-${operation.id}`}>
      <div className="flex items-center gap-2.5 px-4 py-3 transition-colors hover:bg-accent/20">
        <button
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          <ChevronRight
            className={`shrink-0 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
            size={16}
          />
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${getOperationPillClass(meta.tone)}`}
          >
            {operation.position + 1}. {getOperationLabel(operation, messages)}
          </span>
          <span className="min-w-0 truncate font-medium text-sm">
            {getOperationTitle(operation, changeRequest.base, messages, changeRequest.node)}
          </span>
        </button>
        {changedSinceReview ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-review/17 px-2 py-0.5 font-medium text-[11px] text-review-strong dark:text-review-soft">
            <Sparkles size={11} />
            {messages.review.changedSinceReview}
          </span>
        ) : targetHref ? (
          <Link
            className="inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs transition-colors hover:text-foreground hover:underline"
            href={targetHref}
          >
            {getOperationTargetLabel(operation, messages)}
            <ChevronRight size={13} />
          </Link>
        ) : (
          <span className="hidden shrink-0 truncate text-muted-foreground text-xs sm:block">
            {getOperationImpact(operation, messages)}
          </span>
        )}
        {canRevise && !editing ? (
          <button
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 font-medium text-xs transition-colors ${INACTIVE_VIEW_CONTROL_CLASS_NAME}`}
            onClick={() => {
              setOpen(true);
              setEditing(true);
            }}
            type="button"
          >
            <PencilLine size={12} />
            {messages.operationRevise.edit}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="px-4 pb-4">
          {changeRequest.operationCount > 1 && getOperationMessage(operation) ? (
            <RichText className="mb-3 border-primary/30 border-l-2 pl-3 text-sm leading-6">
              {getOperationMessage(operation)}
            </RichText>
          ) : null}
          {editing ? (
            <OperationReviseForm
              changeRequest={changeRequest}
              client={client}
              key={operation.headCommitId}
              onCancel={() => setEditing(false)}
              onRevised={onRevised}
              operation={operation}
            />
          ) : (
            <>
              {/* ABOVE the payload, not below it. The Approve button lives in a
                  sticky rail that is visible without scrolling, so a loss count
                  parked under seven rows of stored payload is one a hurried
                  approver never reads — which is the exact failure this panel
                  exists to prevent. */}
              {operation.operation === "base_convert_field" ? (
                <ConvertFieldImpact changeRequest={changeRequest} operation={operation} />
              ) : null}
              <OperationFieldChanges
                changeRequest={changeRequest}
                fieldUsers={diffFieldUsers}
                operation={operation}
              />
            </>
          )}
          {/* Before their yes there is one way to say something: what should be
              different. A comment here would reach no agent. */}
          {!isAnonymous && !changeRequest.task?.heldFor ? (
            <div className="mt-4">
              <div className="font-medium text-foreground text-xs">
                {messages.review.commentsOnThisChange}
              </div>
              <div className="mt-2">
                <SubjectCommentThread
                  client={client}
                  emptyLabel={messages.comments.noCommentsOperation}
                  placeholder={messages.comments.placeholderOperation}
                  readOnly={readOnly}
                  subjectId={operation.id}
                  subjectType="operation"
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function OperationReviewList({
  changeRequest,
  client,
  focusOperationId,
  onRevised,
  readOnly = false,
}: {
  changeRequest: ChangeRequestVO;
  client: BusabaseDashboardApiClient;
  focusOperationId: string | null;
  onRevised?: () => void | Promise<void>;
  readOnly?: boolean;
}) {
  const operations = changeRequest.operations
    .slice()
    .sort((first, second) => first.position - second.position);

  return (
    <div className="mt-3 overflow-hidden rounded-lg border bg-background/40">
      {operations.map((operation) => (
        <OperationReviewSection
          changeRequest={changeRequest}
          client={client}
          defaultOpen={
            focusOperationId ? operation.id === focusOperationId : operations.length === 1
          }
          key={operation.id}
          onRevised={onRevised}
          operation={operation}
          readOnly={readOnly}
        />
      ))}
    </div>
  );
}

export function ReviewTimelineEntry({
  review,
  showReason = true,
}: {
  review: ReviewVO;
  /** Off when the same words are right below, as a comment. */
  showReason?: boolean;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const approved = review.verdict === "approved";
  return (
    <div className="flex items-start gap-2.5 rounded-lg border bg-background/40 px-3 py-2.5">
      <span
        className={`mt-0.5 shrink-0 ${
          approved
            ? "text-merged-strong dark:text-merged-soft"
            : "text-rejected-strong dark:text-rejected-soft"
        }`}
      >
        {approved ? <Check size={16} /> : <X size={16} />}
      </span>
      <div className="min-w-0">
        <div className="text-sm">
          <UserRefButton
            fallbackId={review.reviewerId}
            user={review.reviewer}
            title={messages.identity.reviewerDetail}
          />{" "}
          {approved ? messages.review.approvedChangeRequest : messages.review.requestedChanges}
          <span className="ml-2 text-muted-foreground text-xs">
            {formatDetailTime(review.createdAt, locale)}
          </span>
        </div>
        {review.reason && showReason ? (
          <RichText className="mt-1 text-sm leading-6">{review.reason}</RichText>
        ) : null}
      </div>
    </div>
  );
}

export function MergeTimelineEntry({ event }: { event: AuditEventVO }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();

  return (
    <div className="flex items-start gap-2.5 rounded-lg border bg-background/40 px-3 py-2.5">
      <span className="mt-0.5 shrink-0 text-merged-strong dark:text-merged-soft">
        <GitMerge size={16} />
      </span>
      <div className="min-w-0">
        <div className="text-sm">
          <UserRefButton
            fallbackId={event.actorId}
            user={event.actor}
            title={messages.identity.mergerDetail}
          />{" "}
          {messages.review.mergedThisChangeRequest}
          <span className="ml-2 text-muted-foreground text-xs">
            {formatDetailTime(event.createdAt, locale)}
          </span>
        </div>
      </div>
    </div>
  );
}

export function RevisionTimelineEntry({ event }: { event: AuditEventVO }) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();

  return (
    <div className="flex items-start gap-2.5 rounded-lg border bg-background/40 px-3 py-2.5">
      <span className="mt-0.5 shrink-0 text-muted-foreground">
        <PencilLine size={16} />
      </span>
      <div className="min-w-0">
        <div className="text-sm">
          <UserRefButton
            fallbackId={event.actorId}
            user={event.actor}
            title={messages.identity.reviewerDetail}
          />{" "}
          {messages.review.revisedThisChangeRequest}
          <span className="ml-2 text-muted-foreground text-xs">
            {formatDetailTime(event.createdAt, locale)}
          </span>
        </div>
      </div>
    </div>
  );
}

export type DiscussionTimelineItem =
  | { review: ReviewVO; timestamp: string; type: "review" }
  | { event: AuditEventVO; timestamp: string; type: "merge" }
  | { event: AuditEventVO; timestamp: string; type: "revision" };

export const getChangeRequestMergeEvents = (
  auditEvents: AuditEventVO[],
  changeRequestId: string,
): AuditEventVO[] =>
  auditEvents.filter(
    (event) =>
      event.changeRequestId === changeRequestId && event.action === "change_request.merged",
  );

/**
 * `change_request.updated` is written by several paths; only `reviseOperation`
 * tags it `revision: true` (see `logic/cr-lifecycle.ts`), so the timeline shows
 * re-authoring without also surfacing unrelated lifecycle bookkeeping.
 */
export const getChangeRequestRevisionEvents = (
  auditEvents: AuditEventVO[],
  changeRequestId: string,
): AuditEventVO[] =>
  auditEvents.filter(
    (event) =>
      event.changeRequestId === changeRequestId &&
      event.action === "change_request.updated" &&
      event.metadata.revision === true,
  );

export function ChangeRequestDiscussion({
  auditEvents,
  changeRequest,
  client,
  readOnly = false,
}: {
  auditEvents: AuditEventVO[];
  changeRequest: ChangeRequestVO;
  client: BusabaseDashboardApiClient;
  readOnly?: boolean;
}) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const timeline = useMemo<DiscussionTimelineItem[]>(() => {
    const reviewItems = changeRequest.reviews.map((review) => ({
      review,
      timestamp: review.createdAt,
      type: "review" as const,
    }));
    const mergeItems = getChangeRequestMergeEvents(auditEvents, changeRequest.id).map((event) => ({
      event,
      timestamp: event.createdAt,
      type: "merge" as const,
    }));
    const revisionItems = getChangeRequestRevisionEvents(auditEvents, changeRequest.id).map(
      (event) => ({
        event,
        timestamp: event.createdAt,
        type: "revision" as const,
      }),
    );

    return [...reviewItems, ...mergeItems, ...revisionItems].sort((first, second) =>
      first.timestamp.localeCompare(second.timestamp),
    );
  }, [auditEvents, changeRequest.id, changeRequest.reviews]);

  /**
   * The people this Change Request already names, offered to the `@` picker
   * alongside the thread's own comment authors. Not a member query: this package
   * has no space-member endpoint by design, so the mentionable set is whoever
   * the VOs on screen already identify.
   */
  const mentionCandidates = useMemo(() => getPeopleOnChangeRequest(changeRequest), [changeRequest]);
  const { data: comments = [] } = useQuery({
    ...commentsOn(client, "change_request", changeRequest.id),
    enabled: !isAnonymous,
  });

  return (
    <section className="mt-8 max-w-4xl">
      <div className="font-semibold text-base">{messages.review.discussion}</div>
      {timeline.length > 0 ? (
        <div className="mt-3 flex flex-col gap-2">
          {timeline.map((item) => (
            <Fragment key={item.type === "review" ? item.review.id : item.event.id}>
              {item.type === "review" ? (
                <ReviewTimelineEntry
                  review={item.review}
                  showReason={!isSaidInComment(item.review, comments)}
                />
              ) : item.type === "merge" ? (
                <MergeTimelineEntry event={item.event} />
              ) : (
                <RevisionTimelineEntry event={item.event} />
              )}
            </Fragment>
          ))}
        </div>
      ) : null}
      {!isAnonymous ? (
        <div className="mt-3">
          <SubjectCommentThread
            client={client}
            emptyLabel={
              readOnly ? messages.comments.noComments : messages.comments.noCommentsDiscussion
            }
            extraMentionCandidates={mentionCandidates}
            placeholder={messages.comments.placeholderDiscussion}
            readOnly={readOnly}
            subjectId={changeRequest.id}
            subjectType="change_request"
          />
        </div>
      ) : null}
    </section>
  );
}

export type ReviewAction = "approve" | "reject" | "merge" | "close";

export type SendReview = (
  changeRequestId: string,
  reason?: string,
  mentions?: CommentMentionInputDTO[],
) => void;

interface InboxQueueNavigation {
  onBack: () => void;
  canPrevious: boolean;
  canNext: boolean;
  isLoading: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

export function FinishReviewComposer({
  changeRequest,
  client,
  currentUserId = null,
  pendingAction,
  onApprove,
  onClose,
  onMerge,
  onReject,
}: {
  changeRequest: ChangeRequestVO;
  client: CommentsClient;
  currentUserId?: string | null;
  pendingAction: ReviewAction | null;
  onApprove: SendReview;
  onClose: (changeRequestId: string, reason?: string) => void;
  onMerge: (changeRequestId: string) => void;
  onReject: SendReview;
}) {
  const messages = useCoreI18n();
  const [verdict, setVerdict] = useState<"approve" | "reject" | null>(
    changeRequest.status === "changes_requested" ? null : "approve",
  );
  const summary = useMentionComposer();
  const { reset: clearSummary } = summary;
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const knownPeople = useMemo(() => getPeopleOnChangeRequest(changeRequest), [changeRequest]);
  const isPending = pendingAction !== null;

  useEffect(() => {
    setVerdict(changeRequest.status === "changes_requested" ? null : "approve");
    clearSummary();
  }, [changeRequest.status, clearSummary]);

  // Approve / request changes / merge / close all share one server gate. When
  // the detail read says the viewer fails it, offer none of them — a button
  // that only ever answers FORBIDDEN is not an action. `undefined` (a list row
  // without the field) keeps the controls; the server still enforces.
  const isActionable = ["in_review", "changes_requested", "approved", "conflict"].includes(
    changeRequest.status,
  );
  const isSubmitter =
    currentUserId !== null &&
    (changeRequest.submittedBy === currentUserId ||
      changeRequest.submittedByUser?.id === currentUserId);
  // Detail reads return viewerCanClose, but a list-seeded route can render once
  // before that response arrives. Fall back to the submission identity only
  // while the permission is unknown; an explicit server denial wins.
  const canWithdraw =
    changeRequest.viewerCanClose === true ||
    (changeRequest.viewerCanClose === undefined && isSubmitter);
  if (isActionable && changeRequest.viewerCanApprove === false) {
    if (canWithdraw) {
      return (
        <button
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-border px-3 py-2.5 font-semibold text-sm transition-colors hover:bg-muted disabled:opacity-60"
          data-testid="withdraw-change-request"
          disabled={isPending}
          onClick={() => onClose(changeRequest.id)}
          type="button"
        >
          <X size={16} />
          {messages.review.closeChangeRequest}
        </button>
      );
    }
    return (
      <div className="text-muted-foreground text-sm leading-6" data-testid="review-not-permitted">
        {messages.review.cannotApproveHint}
      </div>
    );
  }

  if (changeRequest.status === "approved") {
    return (
      <div className="flex flex-col gap-2">
        <button
          aria-busy={pendingAction === "merge"}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2.5 font-semibold text-primary-foreground text-sm disabled:opacity-60"
          disabled={isPending}
          onClick={() => onMerge(changeRequest.id)}
          type="button"
        >
          {pendingAction === "merge" ? (
            <Loader2 className="animate-spin" size={16} />
          ) : (
            <GitMerge size={16} />
          )}
          {messages.review.mergeIntoBase}
        </button>
        <button
          className="text-muted-foreground text-xs transition-colors hover:text-foreground"
          disabled={isPending}
          onClick={() => onClose(changeRequest.id)}
          type="button"
        >
          {messages.review.closeChangeRequest}
        </button>
      </div>
    );
  }

  // Conflict: no approve/merge path. For a FIELD conflict, resolving means
  // revising the proposed change (the operation editor), so the hint says so.
  // For a STALE TARGET it does not: revise re-authors an operation's fields and
  // cannot drop one from a batch, so telling the reviewer to revise would send
  // them somewhere that can't help. Close-and-resubmit is the honest exit.
  if (changeRequest.status === "conflict") {
    const conflict = getChangeRequestConflict(changeRequest);
    const isStaleTarget = Boolean(conflict?.reason && STALE_TARGET_REASONS.has(conflict.reason));
    const hint =
      conflict?.reason === "record_layout_changed"
        ? messages.review.layoutConflictHint
        : isStaleTarget
          ? messages.review.staleTargetHint
          : messages.review.conflictComposerHint;
    return (
      <div className="flex flex-col gap-2">
        <div className="rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-xs leading-5 dark:text-rejected-soft">
          {hint}
        </div>
        <button
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-border px-3 py-2.5 font-semibold text-sm transition-colors hover:bg-muted disabled:opacity-60"
          disabled={isPending}
          onClick={() => onClose(changeRequest.id)}
          type="button"
        >
          <X size={16} />
          {messages.review.closeChangeRequest}
        </button>
      </div>
    );
  }

  // Reviewable: open (in_review) or awaiting-re-review (changes_requested).
  if (changeRequest.status !== "in_review" && changeRequest.status !== "changes_requested") {
    return (
      <div className="flex items-center gap-2 text-muted-foreground text-sm">
        <GitMerge size={16} />
        {getChangeRequestReviewMessage(changeRequest, messages)}
      </div>
    );
  }

  const rejectNeedsReason = verdict === "reject" && summary.body.trim().length === 0;
  const verdictRequired = verdict === null;
  const submit = () => {
    if (!verdict) {
      return;
    }
    const { body: note, mentions } = trimmedSubmission(summary.body, summary.mentions);
    if (verdict === "reject") {
      if (!note) {
        return;
      }
      onReject(changeRequest.id, note, mentions);
    } else {
      onApprove(changeRequest.id, note || undefined, mentions);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {changeRequest.status === "changes_requested" ? (
        <div className="rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2 text-rejected-strong text-xs leading-5 dark:text-rejected-soft">
          {messages.review.changesRequestedHint}
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5 text-sm">
        <label className="flex cursor-pointer items-center gap-2">
          <input
            checked={verdict === "approve"}
            disabled={isPending}
            name="cr-verdict"
            onChange={() => setVerdict("approve")}
            type="radio"
          />
          <Check className="text-merged-strong dark:text-merged-soft" size={15} />
          {messages.review.approve}
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            checked={verdict === "reject"}
            disabled={isPending}
            name="cr-verdict"
            onChange={() => setVerdict("reject")}
            type="radio"
          />
          <X className="text-rejected-strong dark:text-rejected-soft" size={15} />
          {messages.review.requestChanges}
        </label>
      </div>
      <div className="flex flex-col">
        <MentionTextarea
          className="min-h-20"
          client={client}
          composer={summary}
          disabled={isPending}
          knownPeople={knownPeople}
          label={messages.review.reviewSummary}
          placeholder={
            verdict === "reject"
              ? messages.review.requestChangesPlaceholder
              : messages.review.approveNotePlaceholder
          }
          subjectId={changeRequest.id}
          subjectType="change_request"
          textareaRef={summaryRef}
        />
        {hasAgentMention(summary.mentions) ? (
          <AgentStartsHint />
        ) : (
          <span className="text-[11px] text-muted-foreground">{messages.comments.mentionHint}</span>
        )}
      </div>
      <button
        aria-busy={pendingAction === "approve" || pendingAction === "reject"}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2.5 font-semibold text-primary-foreground text-sm disabled:cursor-not-allowed disabled:opacity-60"
        disabled={isPending || rejectNeedsReason || verdictRequired}
        onClick={submit}
        type="button"
      >
        {pendingAction === "approve" || pendingAction === "reject" ? (
          <Loader2 className="animate-spin" size={16} />
        ) : null}
        {verdict === "reject" ? messages.review.requestChanges : messages.review.approve}
      </button>
      <button
        className="text-muted-foreground text-xs transition-colors hover:text-foreground"
        disabled={isPending}
        onClick={() => onClose(changeRequest.id)}
        type="button"
      >
        {messages.review.closeChangeRequest}
      </button>
    </div>
  );
}

export function ChangeRequestDetailPage({
  auditEvents,
  changeRequest,
  client,
  currentUserId = null,
  focusOperationId,
  pendingAction,
  onApprove,
  onClose,
  onMerge,
  onReject,
  onRevised,
  queueNavigation,
  readOnly = false,
}: {
  auditEvents: AuditEventVO[];
  changeRequest: ChangeRequestVO | null;
  client: BusabaseDashboardApiClient;
  currentUserId?: string | null;
  focusOperationId: string | null;
  pendingAction: ReviewAction | null;
  onApprove: SendReview;
  onClose: (changeRequestId: string, reason?: string) => void;
  onMerge: (changeRequestId: string) => void;
  onReject: SendReview;
  onRevised?: () => void | Promise<void>;
  queueNavigation?: InboxQueueNavigation;
  readOnly?: boolean;
}) {
  const messages = useCoreI18n();
  useEffect(() => {
    if (!queueNavigation) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) {
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, button, [contenteditable="true"], [role="dialog"]')
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], dialog[open]') || queueNavigation.isLoading) {
        return;
      }
      if (event.key.toLowerCase() === "j" && queueNavigation.canNext) {
        event.preventDefault();
        queueNavigation.onNext();
      } else if (event.key.toLowerCase() === "k" && queueNavigation.canPrevious) {
        event.preventDefault();
        queueNavigation.onPrevious();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [queueNavigation]);

  if (!changeRequest) {
    return (
      <div className="flex-1 p-4">
        <section className="mx-auto max-w-4xl">
          <BackLink href="/change-requests" label={messages.nav.changeRequests} />
          <EmptyState title={messages.review.notFoundTitle} body={messages.review.notFoundBody} />
        </section>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <section className="min-h-0 flex-1 overflow-auto">
        <ChangeRequestReviewLayout
          auditEvents={auditEvents}
          changeRequest={changeRequest}
          client={client}
          currentUserId={currentUserId}
          focusOperationId={focusOperationId}
          pendingAction={pendingAction}
          onApprove={onApprove}
          onClose={onClose}
          onMerge={onMerge}
          onReject={onReject}
          onRevised={onRevised}
          queueNavigation={queueNavigation}
          readOnly={readOnly}
        />
      </section>
    </div>
  );
}

export function ChangeRequestReviewLayout({
  auditEvents,
  changeRequest,
  client,
  currentUserId = null,
  focusOperationId,
  pendingAction,
  onApprove,
  onClose,
  onMerge,
  onReject,
  onRevised,
  queueNavigation,
  readOnly = false,
}: {
  auditEvents: AuditEventVO[];
  changeRequest: ChangeRequestVO;
  client: BusabaseDashboardApiClient;
  currentUserId?: string | null;
  focusOperationId: string | null;
  pendingAction: ReviewAction | null;
  onApprove: SendReview;
  onClose: (changeRequestId: string, reason?: string) => void;
  onMerge: (changeRequestId: string) => void;
  onReject: SendReview;
  onRevised?: () => void | Promise<void>;
  queueNavigation?: InboxQueueNavigation;
  readOnly?: boolean;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const approvedReview = useMemo(
    () =>
      changeRequest.reviews
        .filter((review) => review.verdict === "approved")
        .sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0] ?? null,
    [changeRequest.reviews],
  );
  const mergeEvent = useMemo(
    () =>
      getChangeRequestMergeEvents(auditEvents, changeRequest.id).sort((first, second) =>
        second.createdAt.localeCompare(first.createdAt),
      )[0] ?? null,
    [auditEvents, changeRequest.id],
  );
  const [panelOpen, setPanelOpen] = useState(true);
  const orpc = useDashboardOrpc();
  const { task } = changeRequest;
  const isSettled = !["in_review", "changes_requested", "approved"].includes(changeRequest.status);
  const heldForYou = orpc && task?.heldForYou && task.id ? { orpc, taskId: task.id } : null;
  // Nobody reviews this one yet: it waits for one person's yes.
  const waitsForOk =
    task?.heldFor && changeRequest.status === "in_review"
      ? task.heldForYou
        ? taskMessages[locale].needsYourOk
        : fmt(taskMessages[locale].needsOk, {
            name: formatUserRefLabel(task.heldFor, task.heldFor.id, messages),
          })
      : null;
  const submissionIdentity = resolveSubmissionIdentity(
    changeRequest.submittedByUser,
    changeRequest.submittedBy,
    changeRequest.sourceAttribution,
    messages,
  );

  useEffect(() => {
    if (!focusOperationId) {
      return;
    }
    const element = document.getElementById(`op-${focusOperationId}`);
    element?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [focusOperationId]);

  return (
    <div
      className="mx-auto max-w-6xl px-6 py-5"
      data-change-request-read-only={readOnly ? "true" : undefined}
    >
      <div className="mb-2 flex items-center justify-between gap-3">
        {queueNavigation ? (
          <button
            className="inline-flex items-center gap-1.5 text-muted-foreground text-xs transition-colors hover:text-foreground"
            onClick={queueNavigation.onBack}
            type="button"
          >
            <ArrowLeft size={14} />
            {messages.nav.changeRequests}
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1">
          {queueNavigation ? (
            <>
              <button
                aria-keyshortcuts="K"
                aria-label={messages.inbox.previousRequest}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                disabled={!queueNavigation.canPrevious || queueNavigation.isLoading}
                onClick={queueNavigation.onPrevious}
                title={`${messages.inbox.previousRequest} (K)`}
                type="button"
              >
                <ChevronLeft size={17} />
              </button>
              <button
                aria-keyshortcuts="J"
                aria-label={messages.inbox.nextRequest}
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                disabled={!queueNavigation.canNext || queueNavigation.isLoading}
                onClick={queueNavigation.onNext}
                title={`${messages.inbox.nextRequest} (J)`}
                type="button"
              >
                <ChevronRight size={17} />
              </button>
            </>
          ) : null}
          <RailToggleButton onToggle={() => setPanelOpen((current) => !current)} open={panelOpen} />
        </div>
      </div>
      <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_auto]">
        <main className="min-w-0">
          <h1 className="max-w-3xl font-semibold text-2xl leading-tight">
            {getChangeRequestTitle(changeRequest, messages)}
          </h1>
          <div className="mt-2.5 flex flex-wrap gap-2 text-muted-foreground text-xs">
            <SourceAttributionInline
              channelLabel={submissionIdentity.channelLabel}
              credentialLabel={submissionIdentity.credentialLabel}
              owner={
                changeRequest.submittedByUser ? (
                  <UserRefButton
                    fallbackId={changeRequest.submittedBy}
                    label={submissionIdentity.ownerLabel}
                    labelClassName="font-medium text-muted-foreground"
                    title={messages.identity.submitterDetail}
                    user={changeRequest.submittedByUser}
                  />
                ) : (
                  <span className="font-medium">{submissionIdentity.ownerLabel}</span>
                )
              }
            />
            {changeRequest.sourceAttribution?.playbook ? (
              <>
                <span>·</span>
                <PlaybookChip playbook={changeRequest.sourceAttribution.playbook} />
              </>
            ) : null}
            {submissionIdentity.identityUnavailable ? (
              <>
                <span>·</span>
                <span>{messages.identity.sourceUnavailable}</span>
              </>
            ) : null}
            <span>·</span>
            {getChangeRequestScopeHref(changeRequest) ? (
              <Link
                className="text-primary transition-colors hover:underline"
                href={getChangeRequestScopeHref(changeRequest) ?? "#"}
              >
                {getChangeRequestScopeName(changeRequest, messages)}
              </Link>
            ) : (
              <span>{getChangeRequestScopeName(changeRequest, messages)}</span>
            )}
            <span>·</span>
            <span>{formatDetailTime(changeRequest.createdAt, locale)}</span>
          </div>
          <div className="mt-5 max-w-4xl rounded-lg border bg-background/60 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2 py-0.5 font-medium text-xs ${statusTone(changeRequest.status)}`}
              >
                {waitsForOk ?? changeRequestStatusLabel(changeRequest.status, messages)}
              </span>
              {getChangeRequestRiskHints(changeRequest, messages).map((risk) => (
                <span
                  className="rounded-full bg-review/17 px-2 py-0.5 font-medium text-[11px] text-review-strong dark:text-review-soft"
                  key={risk}
                >
                  {risk}
                </span>
              ))}
            </div>
            {getChangeRequestMessage(changeRequest) ? (
              <RichText className="mt-2 border-primary/30 border-l-2 pl-3 text-sm leading-6">
                {getChangeRequestMessage(changeRequest)}
              </RichText>
            ) : null}
            <p className="mt-2 text-muted-foreground text-sm leading-6">
              {getChangeRequestBrief(changeRequest, messages)}
            </p>
          </div>

          <ConflictDiffPanel changeRequest={changeRequest} />
          <RestoredSlugChangesPanel changeRequest={changeRequest} />

          <section className="mt-6 max-w-4xl">
            <div className="font-semibold text-base">{messages.review.whatWillChange}</div>
            <OperationReviewList
              changeRequest={changeRequest}
              client={client}
              focusOperationId={focusOperationId}
              onRevised={onRevised}
              readOnly={readOnly}
            />
          </section>

          <ChangeRequestDiscussion
            auditEvents={auditEvents}
            changeRequest={changeRequest}
            client={client}
            readOnly={readOnly || Boolean(task?.heldFor)}
          />
        </main>

        <BusabaseSidePanel open={panelOpen}>
          {orpc && !readOnly && !task?.heldFor && !isSettled ? (
            <ChangeReviewer changeRequestId={changeRequest.id} orpc={orpc} />
          ) : null}
          {readOnly ? null : (
            <SidebarPanel
              title={heldForYou ? taskMessages[locale].yourOk : messages.review.finishReview}
            >
              {heldForYou ? (
                <YourOk
                  changeRequest={changeRequest}
                  isRejecting={pendingAction === "reject"}
                  onReject={onReject}
                  onSettled={onRevised}
                  orpc={heldForYou.orpc}
                  taskId={heldForYou.taskId}
                />
              ) : task?.heldFor ? (
                <WaitsForTheirOk task={task} />
              ) : (
                <>
                  {task ? <PreparedForTask task={task} /> : null}
                  <FinishReviewComposer
                    changeRequest={changeRequest}
                    client={client}
                    currentUserId={currentUserId}
                    pendingAction={pendingAction}
                    onApprove={onApprove}
                    onClose={onClose}
                    onMerge={onMerge}
                    onReject={onReject}
                  />
                </>
              )}
            </SidebarPanel>
          )}

          <SidebarPanel quiet title={messages.common.description}>
            <div className="mb-3 text-sm">
              {waitsForOk ?? getChangeRequestReviewMessage(changeRequest, messages)}
            </div>
            {approvedReview ? (
              <SidebarRow
                label={messages.review.approvedBy}
                value={
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <UserRefButton
                      fallbackId={approvedReview.reviewerId}
                      labelClassName="font-medium"
                      title={messages.identity.reviewerDetail}
                      user={approvedReview.reviewer}
                    />
                    <span className="shrink-0">·</span>
                    <span className="shrink-0">
                      {formatDetailTime(approvedReview.createdAt, locale)}
                    </span>
                  </span>
                }
              />
            ) : null}
            {mergeEvent ? (
              <SidebarRow
                label={messages.review.mergedBy}
                value={
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <UserRefButton
                      fallbackId={mergeEvent.actorId}
                      labelClassName="font-medium"
                      title={messages.identity.mergerDetail}
                      user={mergeEvent.actor}
                    />
                    <span className="shrink-0">·</span>
                    <span className="shrink-0">
                      {formatDetailTime(mergeEvent.createdAt, locale)}
                    </span>
                  </span>
                }
              />
            ) : null}
            <SidebarRow
              label={messages.common.created}
              value={formatDetailTime(changeRequest.createdAt, locale)}
            />
            <SidebarRow
              label={messages.common.updated}
              value={formatDetailTime(changeRequest.updatedAt, locale)}
            />
          </SidebarPanel>
        </BusabaseSidePanel>
      </div>
    </div>
  );
}
