import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import type { ChangeRequestVO, MentionInboxItemVO } from "busabase-contract/types";
import { ChevronDown, Inbox, Loader2 } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { NeedRow, OpenReviews, Partly, useWaitingCopy } from "../../waiting/components/waiting-row";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import { UNASSIGNED_REVIEWS } from "../../waiting/utils/waiting-view";
import { type ActivityEvent, buildActivityEventFromItem } from "../helpers/activity-events";
import {
  changeRequestStatusLabel,
  getChangeRequestMessage,
  getChangeRequestOperationLabel,
  getChangeRequestRiskHints,
  getChangeRequestScopeName,
  getChangeRequestSummary,
  getChangeRequestTitle,
  statusAccent,
  statusTone,
} from "../helpers/change-request";
import { formatListTime, formatUserRefLabel } from "../helpers/format";
import {
  getLocationPath,
  INBOX_PAGE_SIZES,
  INBOX_VIEW_KEYS,
  type InboxPageSize,
  type InboxQueueContext,
  type InboxViewKey,
  inboxQueueFilter,
  inboxTabLabel,
  readInboxPile,
  readInboxQueueContext,
  writeInboxQueueContext,
} from "../helpers/inbox";
import { useHrefWithCurrentSearch } from "../helpers/link-search";
import { resolveSubmissionIdentity } from "../helpers/source-attribution";
import type { BusabaseListGroup } from "../helpers/view-types";
import { useKeepFocus } from "../hooks/use-keep-focus";
import { ActivityRow } from "./activity";
import { PlaybookChip } from "./playbook-chip";
import { EmptyState } from "./primitives";
import { RecordsPaginationBar } from "./records-pagination-bar";
import { InboxListSkeleton } from "./skeletons";
import { SourceAttributionInline } from "./source-attribution";

function BusabaseList({
  empty,
  groups,
  header,
  toolbar,
  pagination,
  isLoading,
  isError,
  onRetry,
  errorBody,
}: {
  empty: ReactNode;
  groups: BusabaseListGroup[];
  /** Above the first row, also when there is none. */
  header?: ReactNode;
  toolbar?: ReactNode;
  /** Rendered in a sticky footer under the list — the shared paginator bar. */
  pagination?: ReactNode;
  /** True while the first page is still in flight — renders a skeleton, never the empty state (a "0 rows" empty state is otherwise indistinguishable from "still loading"). */
  isLoading?: boolean;
  /** True when the page query failed — renders a retry prompt instead of silently falling back to the empty state. */
  isError?: boolean;
  onRetry?: () => void;
  errorBody?: string;
}) {
  const messages = useCoreI18n();
  const keepFocus = useKeepFocus<HTMLDivElement>();
  const visibleGroups = groups.filter((group) =>
    typeof group.count === "number" ? group.count > 0 : Boolean(group.items),
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {toolbar ? (
        <div
          className="flex min-h-12 min-w-0 items-center justify-between gap-3 overflow-hidden border-b px-3 py-2 sm:px-5"
          data-testid="inbox-toolbar"
        >
          {toolbar}
        </div>
      ) : null}
      <div
        className="min-h-0 flex-1 overflow-auto px-5 py-3 outline-none"
        ref={keepFocus}
        tabIndex={-1}
      >
        {isLoading || isError ? null : header}
        {isLoading ? (
          <InboxListSkeleton />
        ) : isError ? (
          <EmptyState
            action={
              <button
                className="inline-flex h-8 items-center rounded-md border border-border/70 px-3 font-medium text-xs transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => onRetry?.()}
                type="button"
              >
                {messages.inbox.retry}
              </button>
            }
            body={errorBody ?? messages.inbox.loadFailedBody}
            title={messages.inbox.loadFailedTitle}
          />
        ) : visibleGroups.length > 0 ? (
          <div className="space-y-3">
            {visibleGroups.map((group, index) => (
              <div key={`${group.title ?? "list"}-${index}`}>
                {group.title ? (
                  <div className="rounded-md bg-muted/40 px-3 py-1.5 font-medium text-muted-foreground text-xs">
                    {group.title}
                    {typeof group.count === "number" ? (
                      <span className="ml-1 font-mono">{group.count}</span>
                    ) : null}
                  </div>
                ) : null}
                <div className="divide-y">{group.items}</div>
              </div>
            ))}
          </div>
        ) : (
          empty
        )}
      </div>
      {pagination ? <div className="border-t px-3 py-2 sm:px-5">{pagination}</div> : null}
    </section>
  );
}

const INBOX_PAGE_SIZE = 50;

export function InboxView({
  activeView,
  emptyGuide,
  orpc,
  onBatchReview,
  isBatchPending,
}: {
  activeView: InboxViewKey;
  emptyGuide?: ReactNode;
  orpc: BusabaseQueryUtils;
  onBatchReview: (action: "approveMerge" | "reject", ids: string[], approvedIds?: string[]) => void;
  isBatchPending: boolean;
}) {
  const isWaitingUnavailable = useWaiting(orpc).data === null;
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {activeView === "waiting" && !isWaitingUnavailable ? (
        <WaitingList orpc={orpc} />
      ) : (
        <InboxList
          // On a server older than the first tab, what is in review is the next best thing.
          activeView={activeView === "waiting" ? "review" : activeView}
          emptyGuide={emptyGuide}
          orpc={orpc}
          onBatchReview={onBatchReview}
          isBatchPending={isBatchPending}
        />
      )}
    </div>
  );
}

const useUnreadMentions = (orpc: BusabaseQueryUtils, enabled = true): number =>
  useQuery({
    ...orpc.comments.listMentions.queryOptions({ input: { page: 1, pageSize: 1 } }),
    enabled,
  }).data?.unreadCount ?? 0;

/** The tab's number. None while it is not known: a 0 would say that nothing waits. */
const waitingNumber = (waiting: WaitingVO | null | undefined): number | undefined =>
  waiting && !(waiting.incomplete && waiting.needsYou.count === 0)
    ? waiting.needsYou.count
    : undefined;

/** The first tab: everything that stops without the reader, the urgent things on top. */
function WaitingList({ orpc }: { orpc: BusabaseQueryUtils }) {
  const { copy, whyFailed } = useWaitingCopy();
  const waiting = useWaiting(orpc);
  const counts = useQuery(orpc.changeRequests.counts.queryOptions({})).data;
  const mentions = useUnreadMentions(orpc);
  const { count = 0, items = [] } = waiting.data?.needsYou ?? {};
  const left = count - items.length;
  const isPartly = waiting.data?.incomplete === true;
  // What could be read holds nothing, so "nothing waits" would be a guess.
  const isUnknown = isPartly && count === 0;
  return (
    <BusabaseList
      empty={
        <>
          <EmptyState body={copy.emptyBody} icon={Inbox} title={copy.empty} />
          <OpenReviews count={waiting.data?.openReviews?.count} />
        </>
      }
      errorBody={isUnknown ? copy.incomplete : whyFailed(waiting.error, copy.loadFailed)}
      groups={[
        {
          count,
          items: (
            <div className="grid gap-2">
              <ul className="grid gap-2" data-testid="inbox-waiting">
                {items.map((item) => (
                  <NeedRow item={item} key={`${item.kind}:${item.id}`} orpc={orpc} />
                ))}
              </ul>
              {left > 0 ? (
                <p className="px-1 text-muted-foreground text-xs">
                  {fmt(copy.more, { count: left })}
                </p>
              ) : null}
              <OpenReviews count={waiting.data?.openReviews?.count} />
              {isPartly ? <Partly onRetry={() => void waiting.refetch()} /> : null}
            </div>
          ),
        },
      ]}
      isError={isUnknown || (waiting.isError && !waiting.data)}
      isLoading={waiting.isPending}
      onRetry={() => void waiting.refetch()}
      toolbar={
        <BusabaseListToolbar
          activeView="waiting"
          counts={{
            waiting: waitingNumber(waiting.data),
            approved: counts?.approved ?? 0,
            changes: counts?.changes ?? 0,
            created: counts?.created ?? 0,
            mentions,
            merged: counts?.merged ?? 0,
            rejected: counts?.rejected ?? 0,
            review: counts?.review ?? 0,
          }}
        />
      }
    />
  );
}

function InboxList({
  activeView,
  emptyGuide,
  orpc,
  onBatchReview,
  isBatchPending,
}: {
  activeView: InboxViewKey;
  emptyGuide?: ReactNode;
  orpc: BusabaseQueryUtils;
  onBatchReview: (action: "approveMerge" | "reject", ids: string[], approvedIds?: string[]) => void;
  isBatchPending: boolean;
}) {
  const messages = useCoreI18n();
  const { copy: waitingCopy } = useWaitingCopy();
  const queryClient = useQueryClient();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Keep paging in the URL so a reviewer returns to the same position after
  // opening a change request. Tab links explicitly reset inboxPage to 1.
  const urlContext = readInboxQueueContext(search);
  const page = urlContext?.view === activeView ? urlContext.page : 1;
  const pageSize: InboxPageSize = urlContext?.pageSize ?? INBOX_PAGE_SIZE;
  const pile = activeView === "review" ? readInboxPile(search) : undefined;
  const queueContext: InboxQueueContext = { view: activeView, page, pageSize, pile };
  const setPagination = (nextPage: number, nextPageSize: InboxPageSize = pageSize) => {
    const nextSearch = writeInboxQueueContext(search, {
      ...queueContext,
      page: nextPage,
      pageSize: nextPageSize,
    });
    setLocation(`${getLocationPath(location)}?${nextSearch}`, { replace: true });
  };
  // Selection is scoped to the visible list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear when the list changes only
  useEffect(() => {
    setSelectedIds(new Set());
  }, [activeView, pile]);

  const snapshotQuery = useQuery(
    orpc.changeRequests.inboxSnapshot.queryOptions({
      input: { ...inboxQueueFilter(queueContext), page, pageSize },
    }),
  );
  // Seed both the public counts cache and the lightweight global review badge
  // from the same snapshot while the Inbox route is active.
  useEffect(() => {
    if (snapshotQuery.data?.counts) {
      queryClient.setQueryData(
        orpc.changeRequests.counts.queryOptions({}).queryKey,
        snapshotQuery.data.counts,
      );
      queryClient.setQueryData(orpc.changeRequests.reviewCount.queryOptions({}).queryKey, {
        review: snapshotQuery.data.counts.review,
      });
    }
  }, [orpc, queryClient, snapshotQuery.data?.counts]);
  // Mentions are comments, not change requests, so they cannot ride
  // `inboxSnapshot` (which is CR-shaped end to end). Separate query, same list
  // primitives. Only fetched while the tab is active — every other tab would
  // otherwise pay for a query it never renders — except the count, which the
  // badge needs even when you are standing somewhere else.
  const mentionsQuery = useQuery({
    ...orpc.comments.listMentions.queryOptions({ input: { page, pageSize } }),
    enabled: activeView === "mentions",
  });
  const unreadElsewhere = useUnreadMentions(orpc, activeView !== "mentions");
  const unreadMentions =
    activeView === "mentions" ? (mentionsQuery.data?.unreadCount ?? 0) : unreadElsewhere;
  const waitingCount = waitingNumber(useWaiting(orpc).data);

  const markRead = useMutation({
    ...orpc.comments.markMentionsRead.mutationOptions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: orpc.comments.listMentions.queryOptions({ input: { page, pageSize } }).queryKey,
      });
    },
  });

  const counts = snapshotQuery.data?.counts;
  const inboxCounts: InboxCounts = {
    approved: counts?.approved ?? 0,
    changes: counts?.changes ?? 0,
    created: counts?.created ?? 0,
    mentions: unreadMentions,
    merged: counts?.merged ?? 0,
    rejected: counts?.rejected ?? 0,
    review: counts?.review ?? 0,
    waiting: waitingCount,
  };
  const activeChangeRequests = useMemo(
    () => snapshotQuery.data?.changeRequests ?? [],
    [snapshotQuery.data],
  );

  // Selection + batch actions are offered on the review queue (the import
  // approve → merge path). Selection is scoped to the ids currently loaded.
  const selectable = activeView === "review";
  const selected = useMemo(
    () => activeChangeRequests.map((cr) => cr.id).filter((id) => selectedIds.has(id)),
    [activeChangeRequests, selectedIds],
  );
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  const clearSelection = () => setSelectedIds(new Set());

  const renderRow = (changeRequest: ChangeRequestVO) =>
    selectable ? (
      <SelectableChangeRequestRow
        changeRequest={changeRequest}
        key={changeRequest.id}
        onToggle={() => toggleSelected(changeRequest.id)}
        queueContext={queueContext}
        selected={selectedIds.has(changeRequest.id)}
      />
    ) : (
      <ReviewChangeRequestRow
        changeRequest={changeRequest}
        key={changeRequest.id}
        queueContext={queueContext}
      />
    );

  const isOpenStatus = (status: ChangeRequestVO["status"]) =>
    status === "in_review" || status === "changes_requested" || status === "approved";
  const openCreated = activeChangeRequests.filter((changeRequest) =>
    isOpenStatus(changeRequest.status),
  );
  const closedCreated = activeChangeRequests.filter(
    (changeRequest) => !isOpenStatus(changeRequest.status),
  );
  const mentionItems = mentionsQuery.data?.items ?? [];
  const isMentions = activeView === "mentions";
  const groups: BusabaseListGroup[] = isMentions
    ? [
        {
          count: mentionItems.length,
          items: mentionItems.map((item) => (
            <MentionRow
              item={item}
              key={item.commentId}
              onOpen={(commentId) => {
                // Optimistic-ish: the row is already navigating away, so the
                // badge should not wait for the round trip to stop counting a
                // comment the reader is, right now, reading.
                if (item.unread) markRead.mutate({ commentId });
              }}
            />
          )),
        },
      ]
    : activeView === "created"
      ? [
          {
            count: openCreated.length,
            items: openCreated.map(renderRow),
            title: messages.inbox.openChangeRequests,
          },
          {
            count: closedCreated.length,
            items: closedCreated.map(renderRow),
            title: messages.inbox.closedChangeRequests,
          },
        ]
      : [
          {
            count: activeChangeRequests.length,
            items: activeChangeRequests.map(renderRow),
          },
        ];

  return (
    <BusabaseList
      empty={
        <EmptyState
          title={
            isMentions
              ? messages.inbox.mentionsEmpty
              : fmt(messages.inbox.empty, {
                  label: inboxTabLabel(messages, waitingCopy, activeView),
                })
          }
          body={isMentions ? messages.inbox.mentionsEmptyBody : messages.inbox.emptyBody}
          action={isMentions ? undefined : emptyGuide}
        />
      }
      groups={groups}
      header={
        <ListHeader
          onSelectAll={(all) =>
            setSelectedIds(new Set(all ? activeChangeRequests.map(({ id }) => id) : []))
          }
          pile={pile}
          selectable={selectable ? activeChangeRequests.length : 0}
          selected={selected.length}
          total={snapshotQuery.data?.total ?? 0}
        />
      }
      pagination={
        <RecordsPaginationBar
          isFetching={isMentions ? mentionsQuery.isFetching : snapshotQuery.isFetching}
          isLoading={isMentions ? mentionsQuery.isLoading : snapshotQuery.isLoading}
          onPageChange={(next) => setPagination(next)}
          onPageSizeChange={(next) => {
            setPagination(1, next);
          }}
          pageSizeOptions={INBOX_PAGE_SIZES}
          onRetry={() => {
            void (isMentions ? mentionsQuery.refetch() : snapshotQuery.refetch());
          }}
          page={isMentions ? page : (snapshotQuery.data?.page ?? page)}
          pageSize={pageSize}
          total={isMentions ? (mentionsQuery.data?.total ?? 0) : (snapshotQuery.data?.total ?? 0)}
          totalPages={
            isMentions
              ? Math.max(1, Math.ceil((mentionsQuery.data?.total ?? 0) / pageSize))
              : (snapshotQuery.data?.totalPages ?? 0)
          }
        />
      }
      isLoading={isMentions ? mentionsQuery.isLoading : snapshotQuery.isLoading}
      isError={isMentions ? mentionsQuery.isError : snapshotQuery.isError}
      errorBody={
        (isMentions ? mentionsQuery.error : snapshotQuery.error) instanceof Error
          ? (isMentions ? mentionsQuery.error : snapshotQuery.error)?.message
          : undefined
      }
      onRetry={() => {
        void (isMentions ? mentionsQuery.refetch() : snapshotQuery.refetch());
      }}
      toolbar={
        <>
          <BusabaseListToolbar activeView={activeView} counts={inboxCounts} />
          {selectable && selected.length > 0 ? (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-muted-foreground text-xs">
                {fmt(messages.inbox.selectedCount, { count: selected.length })}
              </span>
              <button
                className="inline-flex h-7 items-center rounded-md bg-foreground px-2.5 font-medium text-background text-xs transition-colors hover:bg-foreground/85 disabled:opacity-60"
                disabled={isBatchPending}
                onClick={() => {
                  onBatchReview(
                    "approveMerge",
                    selected,
                    activeChangeRequests
                      .filter(({ id, status }) => status === "approved" && selectedIds.has(id))
                      .map(({ id }) => id),
                  );
                  clearSelection();
                }}
                type="button"
              >
                {messages.inbox.batchApproveMerge}
              </button>
              <button
                className="inline-flex h-7 items-center rounded-md border border-border/70 px-2.5 font-medium text-xs transition-colors hover:bg-accent disabled:opacity-60"
                disabled={isBatchPending}
                onClick={() => {
                  onBatchReview("reject", selected);
                  clearSelection();
                }}
                type="button"
              >
                {messages.inbox.batchReject}
              </button>
              <button
                className="text-muted-foreground text-xs underline-offset-2 hover:underline"
                onClick={clearSelection}
                type="button"
              >
                {messages.inbox.clearSelection}
              </button>
            </div>
          ) : null}
        </>
      }
    />
  );
}

/** Which part of the list this is, the way to all of it, and one tick for the page. */
function ListHeader({
  onSelectAll,
  pile,
  selectable,
  selected,
  total,
}: {
  onSelectAll: (all: boolean) => void;
  pile: string | undefined;
  /** How many rows of this page can be ticked. */
  selectable: number;
  selected: number;
  total: number;
}) {
  const messages = useCoreI18n();
  const { copy } = useWaitingCopy();
  if (!pile && selectable === 0) return null;
  const isAll = selectable > 0 && selected === selectable;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-2 pl-3 text-muted-foreground text-xs">
      {selectable > 0 ? (
        <label className="flex cursor-pointer items-center gap-2">
          <input
            checked={isAll}
            className="size-4 accent-foreground"
            onChange={() => onSelectAll(!isAll)}
            ref={(box) => {
              if (box) box.indeterminate = selected > 0 && !isAll;
            }}
            type="checkbox"
          />
          {messages.base.selectAll}
        </label>
      ) : null}
      {pile ? (
        <span data-pile={pile}>
          {total > 0
            ? `${fmt(pile === UNASSIGNED_REVIEWS ? copy.openReviews : copy.changesCount, { count: total })} `
            : null}
          <Link
            className="underline underline-offset-2"
            href="/inbox?view=review&inboxPage=1&pile="
          >
            {copy.viewAll}
          </Link>
        </span>
      ) : null}
    </div>
  );
}

function SelectableChangeRequestRow({
  changeRequest,
  onToggle,
  queueContext,
  selected,
}: {
  changeRequest: ChangeRequestVO;
  onToggle: () => void;
  queueContext: InboxQueueContext;
  selected: boolean;
}) {
  const messages = useCoreI18n();
  return (
    <div className="flex items-center gap-2 pl-3">
      <input
        aria-label={getChangeRequestTitle(changeRequest, messages)}
        checked={selected}
        className="size-4 shrink-0 accent-foreground"
        onChange={onToggle}
        type="checkbox"
      />
      <div className="min-w-0 flex-1">
        <ReviewChangeRequestRow changeRequest={changeRequest} queueContext={queueContext} />
      </div>
    </div>
  );
}

type InboxCounts = Record<InboxViewKey, number | undefined>;

function BusabaseListToolbar({
  activeView,
  counts,
}: {
  activeView: InboxViewKey;
  counts: InboxCounts;
}) {
  const messages = useCoreI18n();
  const { copy: waitingCopy } = useWaitingCopy();
  const tabs = INBOX_VIEW_KEYS;

  return (
    <nav
      aria-label={messages.nav.inbox}
      className="flex h-8 min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="inbox-view-tabs"
    >
      {tabs.map((tab) => {
        const active = tab === activeView;

        return (
          <Link
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 font-medium text-xs transition-colors ${
              active
                ? "border-border/60 bg-muted/70 text-foreground"
                : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            }`}
            // Every tab must state its own `view` explicitly — including
            // "waiting", which is the default. `SPALink` merges the CURRENT
            // query string into the href (so unrelated params survive
            // navigation), and a bare `/inbox` therefore carries the existing
            // `?view=changes` straight back in: clicking the first tab from any
            // other one navigated to the URL it was already on and looked
            // completely dead. Only a literal `view=waiting` overrides it.
            href={`/inbox?view=${tab}&inboxPage=1&pile=`}
            key={tab}
          >
            <span>{inboxTabLabel(messages, waitingCopy, tab)}</span>
            {counts[tab] === undefined ? null : (
              <span className="font-mono text-[11px] text-muted-foreground">{counts[tab]}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * One comment the reader was `@`-mentioned in.
 *
 * Not a `ChangeRequestVO` row: a mention is a comment, so it gets its own
 * renderer rather than being squeezed into the CR shape the other tabs use.
 * Everything around it — list, pagination, empty state — is still shared.
 */
function MentionRow({
  item,
  onOpen,
}: {
  item: MentionInboxItemVO;
  onOpen: (commentId: string) => void;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const href = useHrefWithCurrentSearch(item.href ?? "");
  const author = formatUserRefLabel(item.author, item.authorId, messages);
  const body = (
    <div className="group relative grid min-h-14 items-center gap-1 py-2.5 pr-3 pl-5 transition-colors hover:bg-accent/25">
      {/* Unread rail, same left-edge scanning affordance the CR rows use. */}
      {item.unread ? (
        <span
          aria-hidden
          className="absolute top-2 bottom-2 left-1.5 w-[3px] rounded-full bg-primary"
        />
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium text-sm">{author}</span>
        {item.unread ? (
          <span className="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 font-medium text-[10px] text-primary">
            {messages.inbox.mentionsUnread}
          </span>
        ) : null}
        <span className="ml-auto shrink-0 text-muted-foreground text-xs">
          {formatListTime(item.createdAt, locale)}
        </span>
      </div>
      <p className="truncate text-muted-foreground text-sm">{item.body}</p>
    </div>
  );

  // A `commit`-scoped comment on no change request has no page to open. It
  // still renders — dropping it would be the one case where being mentioned
  // silently never reaches you — but as static text with a reason, not a link
  // that goes nowhere.
  if (!item.href) {
    return (
      <div key={item.commentId} title={messages.inbox.mentionsNoLink}>
        {body}
      </div>
    );
  }
  return (
    <Link href={href} key={item.commentId} onClick={() => onOpen(item.commentId)}>
      {body}
    </Link>
  );
}

function ReviewChangeRequestRow({
  changeRequest,
  queueContext,
}: {
  changeRequest: ChangeRequestVO;
  queueContext: InboxQueueContext;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const updatedAt = formatListTime(changeRequest.updatedAt, locale);
  const riskHints = getChangeRequestRiskHints(changeRequest, messages);
  const statusLabel = changeRequestStatusLabel(changeRequest.status, messages);
  const message = getChangeRequestMessage(changeRequest);
  const submissionIdentity = resolveSubmissionIdentity(
    changeRequest.submittedByUser,
    changeRequest.submittedBy,
    changeRequest.sourceAttribution,
    messages,
  );
  const href = useHrefWithCurrentSearch(
    `/inbox/${changeRequest.id}?${writeInboxQueueContext("", queueContext)}&inboxItem=${encodeURIComponent(changeRequest.id)}`,
  );

  return (
    <Link
      className="group relative grid min-h-14 items-center gap-2 py-2.5 pr-3 pl-5 transition-colors hover:bg-accent/25 md:grid-cols-[minmax(0,1fr)_220px]"
      data-testid="inbox-change-request-row"
      href={href}
    >
      {/* 3px status rail on the left edge. In a queue this dense, scanning the
          left edge for the green/gold/red rhythm is far faster than reading the
          chip at the end of each row. Inset vertically so consecutive rows read
          as separate marks rather than one continuous stripe. */}
      <span
        aria-hidden="true"
        className={`absolute top-2 bottom-2 left-0 w-[3px] rounded-sm ${statusAccent(changeRequest.status)}`}
      />
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`size-2 shrink-0 rounded-full border ${statusTone(changeRequest.status)}`}
            title={statusLabel}
          />
          <div className="truncate font-semibold text-sm leading-5">
            {getChangeRequestTitle(changeRequest, messages)}
          </div>
          {riskHints.length > 0 ? (
            <span className="hidden shrink-0 rounded-md border border-review/35 bg-review/17 px-1.5 py-0.5 font-medium text-[11px] text-review-strong sm:inline-flex dark:text-review-soft">
              {riskHints.join(" · ")}
            </span>
          ) : null}
        </div>
        {message ? (
          <div className="mt-0.5 truncate text-muted-foreground text-xs">{message}</div>
        ) : null}
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <span className="truncate">{getChangeRequestScopeName(changeRequest, messages)}</span>
          <span>·</span>
          <span>{getChangeRequestOperationLabel(changeRequest, messages)}</span>
          <span>·</span>
          <SourceAttributionInline
            channelLabel={submissionIdentity.channelLabel}
            className="min-w-0 truncate"
            credentialLabel={submissionIdentity.credentialLabel}
            owner={submissionIdentity.ownerLabel}
            showChannel={false}
          />
          {changeRequest.sourceAttribution?.playbook ? (
            <>
              <span>·</span>
              {/* The whole row is a link — a nested <a> is invalid, so plain text here. */}
              <PlaybookChip linked={false} playbook={changeRequest.sourceAttribution.playbook} />
            </>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 items-center justify-between gap-3 text-muted-foreground text-xs md:justify-end">
        <span className="hidden min-w-0 truncate md:block">
          {getChangeRequestSummary(changeRequest, messages)}
        </span>
        <span
          className="shrink-0 font-mono text-[11px] transition-colors group-hover:text-foreground"
          data-testid="change-request-updated-at"
        >
          {updatedAt}
        </span>
      </div>
    </Link>
  );
}

const ACTIVITY_PAGE_SIZE = 40;

export function ActivityView({
  orpc,
  emptyGuide,
}: {
  orpc: BusabaseQueryUtils;
  emptyGuide?: ReactNode;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  // Keyset-paginated feed (activity.listPaged) — the whole CR/record/audit tables
  // are no longer pulled into the browser; each page is rendered from descriptors.
  const listQuery = useInfiniteQuery({
    ...orpc.activity.listPaged.infiniteOptions({
      input: (pageParam: string | undefined) => ({ cursor: pageParam, limit: ACTIVITY_PAGE_SIZE }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  });
  const events = useMemo(
    () =>
      (listQuery.data?.pages.flatMap((page) => page.items) ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null),
    [listQuery.data, messages],
  );

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const recentEvents = events.filter((event) => new Date(event.timestamp) >= today);
  const earlierEvents = events.filter((event) => new Date(event.timestamp) < today);
  const activityGroups = [
    {
      count: recentEvents.length,
      items: recentEvents.map((event) => <ActivityRow event={event} key={event.id} />),
      title: messages.activity.today,
    },
    {
      count: earlierEvents.length,
      items: earlierEvents.map((event) => <ActivityRow event={event} key={event.id} />),
      title: messages.activity.earlier,
    },
  ].filter((group) => group.count > 0);
  const loadError = presentCoreError(
    messages,
    locale,
    listQuery.error,
    messages.inbox.loadFailedBody,
  );

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      <div
        className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-5"
        data-dashboard-scroll="activity"
      >
        {listQuery.isPending ? (
          <InboxListSkeleton />
        ) : listQuery.isError ? (
          <EmptyState
            action={
              <button
                className="inline-flex h-8 items-center rounded-md border border-border/70 px-3 font-medium text-xs transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => listQuery.refetch()}
                type="button"
              >
                {messages.inbox.retry}
              </button>
            }
            body={loadError}
            title={messages.inbox.loadFailedTitle}
          />
        ) : activityGroups.length > 0 ? (
          <div className="w-full space-y-6">
            {activityGroups.map((group) => (
              <div key={group.title}>
                <div className="mb-1.5 flex items-center gap-2 px-2 text-muted-foreground text-xs">
                  <span className="font-medium">{group.title}</span>
                  <span className="font-mono">{group.count}</span>
                </div>
                <div>{group.items}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="w-full">
            <EmptyState
              title={messages.activity.noActivityTitle}
              body={messages.activity.noActivityBody}
              action={emptyGuide}
            />
          </div>
        )}
        {!listQuery.isPending && !listQuery.isError && listQuery.hasNextPage ? (
          <div className="flex items-center justify-center py-4">
            <button
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-muted/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
              disabled={listQuery.isFetchingNextPage}
              onClick={() => listQuery.fetchNextPage()}
              type="button"
            >
              {listQuery.isFetchingNextPage ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : null}
              <span>
                {listQuery.isFetchingNextPage ? messages.common.loading : messages.search.loadMore}
              </span>
              {!listQuery.isFetchingNextPage ? (
                <ChevronDown aria-hidden="true" className="size-3.5" />
              ) : null}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
