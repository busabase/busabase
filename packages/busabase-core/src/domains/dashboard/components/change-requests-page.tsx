"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ChangeRequestCountsVO, ChangeRequestVO } from "busabase-contract/types";
import { ChevronRight } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { markdownOneLine } from "openlib/utils/markdown-preview";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { PersonLink } from "../../people/components/person-name";
import { WaitingListPage } from "../../waiting/components/waiting-list-page";
import { useWaitingCopy } from "../../waiting/components/waiting-row";
import { useOpensOnWaiting } from "../../waiting/hooks/use-opens-on-waiting";
import { useWaiting } from "../../waiting/hooks/use-waiting";
import { numbersOf, UNASSIGNED_REVIEWS } from "../../waiting/utils/waiting-view";
import {
  changeRequestStatusLabel,
  getChangedFields,
  getChangeRequestMessage,
  getChangeRequestReviewMessage,
  getChangeRequestScopeName,
  getChangeRequestTitle,
  groupSameChangeRequests,
  isDestructiveChangeRequest,
  statusAccent,
  statusTone,
} from "../helpers/change-request";
import {
  CHANGE_LISTS,
  type ChangeListKey,
  type ChangeQueueContext,
  changeListHref,
  changeListLabel,
  changeQueueFilter,
  getLocationPath,
  INBOX_PAGE_SIZES,
  type InboxPageSize,
  readChangeBy,
  readChangeList,
  readChangeQueue,
  readPile,
  writeChangeQueue,
} from "../helpers/change-request-lists";
import { formatListTime } from "../helpers/format";
import { useHrefWithCurrentSearch } from "../helpers/link-search";
import { resolveSubmissionIdentity } from "../helpers/source-attribution";
import type { BusabaseListGroup } from "../helpers/view-types";
import { NothingMatches, PersonFilter } from "./list-filters";
import { ListPage, ListTabs } from "./list-page";
import { PlaybookChip } from "./playbook-chip";
import { EmptyState } from "./primitives";
import { RecordsPaginationBar } from "./records-pagination-bar";
import { SourceAttributionInline } from "./source-attribution";

interface Props {
  emptyGuide?: ReactNode;
  isBatchPending: boolean;
  onBatchReview: (action: "approveMerge" | "reject", ids: string[], approvedIds?: string[]) => void;
  orpc: BusabaseQueryUtils;
}

/** Every change request of the space, by how it stands. */
export function ChangeRequestsView({ orpc, ...props }: Props) {
  const asked = readChangeList(useSearch());
  const { data: waiting } = useWaiting(orpc);
  const opensOnWaiting = useOpensOnWaiting(waiting, "changes");
  // On a server that cannot say what waits, what is in review is the next best thing.
  const canWait = waiting !== null;
  const list =
    asked && (asked !== "waiting" || canWait)
      ? asked
      : canWait && opensOnWaiting
        ? "waiting"
        : "review";
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {list === "waiting" ? (
        <WaitingListPage
          area="changes"
          orpc={orpc}
          toolbar={<ChangeListTabs active="waiting" orpc={orpc} />}
        />
      ) : (
        <ChangeRequestList list={list} orpc={orpc} {...props} />
      )}
    </div>
  );
}

/**
 * The numbers come along with every page of a list and are kept in the same place,
 * so the tabs ask for them only while no list is open.
 */
function ChangeListTabs({
  active,
  narrowed,
  orpc,
}: {
  active: ChangeListKey;
  /** The numbers of one person's changes, instead of everybody's. */
  narrowed?: { counts: ChangeRequestCountsVO | undefined };
  orpc: BusabaseQueryUtils;
}) {
  const messages = useCoreI18n();
  const { copy } = useWaitingCopy();
  const { data: waiting } = useWaiting(orpc);
  const { data: everybodys } = useQuery({
    ...orpc.changeRequests.counts.queryOptions({}),
    enabled: active === "waiting",
  });
  const counts = narrowed ? narrowed.counts : everybodys;
  return (
    <ListTabs
      active={active}
      label={messages.nav.changeRequests}
      tabs={CHANGE_LISTS.filter((key) => key !== "waiting" || waiting !== null).map((key) => ({
        count: key === "waiting" ? numbersOf(waiting).changes : counts?.[key],
        href: changeListHref(key),
        key,
        label: changeListLabel(messages, copy, key),
      }))}
    />
  );
}

const PAGE_SIZE = 50;

/** Enough to tell what an update is about; opening it shows them all. */
const MAX_CHANGED_FIELDS = 3;

function ChangeRequestList({
  emptyGuide,
  isBatchPending,
  list,
  onBatchReview,
  orpc,
}: Props & { list: Exclude<ChangeListKey, "waiting"> }) {
  const messages = useCoreI18n();
  const { copy: waitingCopy } = useWaitingCopy();
  const queryClient = useQueryClient();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Keep paging in the URL so a reviewer returns to the same position after
  // opening a change request. Tab links explicitly reset inboxPage to 1.
  const urlContext = readChangeQueue(search);
  const page = urlContext?.list === list ? urlContext.page : 1;
  const pageSize: InboxPageSize = urlContext?.pageSize ?? PAGE_SIZE;
  const pile = list === "review" ? readPile(search) : undefined;
  const by = readChangeBy(search, list);
  const queueContext: ChangeQueueContext = { by, list, page, pageSize, pile };
  const setBy = (next: string | null) =>
    setLocation(
      `${getLocationPath(location)}?${writeChangeQueue(search, {
        ...queueContext,
        by: next ?? undefined,
        page: 1,
      })}`,
      { replace: true },
    );
  const setPagination = (nextPage: number, nextPageSize: InboxPageSize = pageSize) => {
    const nextSearch = writeChangeQueue(search, {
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
  }, [by, list, pile]);

  const snapshotQuery = useQuery(
    orpc.changeRequests.inboxSnapshot.queryOptions({
      input: { ...changeQueueFilter(queueContext), page, pageSize },
    }),
  );
  // Seed both the public counts cache and the lightweight global review badge
  // from the same snapshot while this page is open.
  useEffect(() => {
    if (snapshotQuery.data?.counts && !by) {
      queryClient.setQueryData(
        orpc.changeRequests.counts.queryOptions({}).queryKey,
        snapshotQuery.data.counts,
      );
      queryClient.setQueryData(orpc.changeRequests.reviewCount.queryOptions({}).queryKey, {
        review: snapshotQuery.data.counts.review,
      });
    }
  }, [by, orpc, queryClient, snapshotQuery.data?.counts]);
  const activeChangeRequests = useMemo(
    () => snapshotQuery.data?.changeRequests ?? [],
    [snapshotQuery.data],
  );

  // Selection + batch actions are offered on the review queue (the import
  // approve → merge path). Selection is scoped to the ids currently loaded.
  const selectable = list === "review";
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

  // An agent that sends the same change again leaves copies. They are one row until opened, and
  // only what is on the screen can be ticked: approving every copy would make as many records.
  const [openedIds, setOpenedIds] = useState<Set<string>>(new Set());
  const sameGroups = useMemo(
    () => groupSameChangeRequests(activeChangeRequests),
    [activeChangeRequests],
  );
  const tickableIds = sameGroups.flatMap(({ copies, first }) =>
    openedIds.has(first.id) ? [first.id, ...copies.map(({ id }) => id)] : [first.id],
  );
  const toggleCopies = (firstId: string, copies: readonly ChangeRequestVO[]) => {
    const isOpen = openedIds.has(firstId);
    setOpenedIds((prev) => {
      const next = new Set(prev);
      if (isOpen) next.delete(firstId);
      else next.add(firstId);
      return next;
    });
    if (isOpen) {
      const hidden = new Set(copies.map(({ id }) => id));
      setSelectedIds((prev) => new Set([...prev].filter((id) => !hidden.has(id))));
    }
  };

  const renderChange = (changeRequest: ChangeRequestVO) =>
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
  const renderRows = (changeRequests: readonly ChangeRequestVO[]) =>
    groupSameChangeRequests(changeRequests).map(({ copies, first }) =>
      copies.length === 0 ? (
        renderChange(first)
      ) : (
        <div key={first.id}>
          {renderChange(first)}
          <button
            aria-expanded={openedIds.has(first.id)}
            className={`flex items-center gap-1 pb-2.5 text-muted-foreground text-xs transition-colors hover:text-foreground ${selectable ? "pl-14" : "pl-5"}`}
            onClick={() => toggleCopies(first.id, copies)}
            type="button"
          >
            <ChevronRight
              aria-hidden="true"
              className={`transition-transform ${openedIds.has(first.id) ? "rotate-90" : ""}`}
              size={13}
            />
            {fmt(messages.operation.sameChanges, { count: copies.length })}
          </button>
          {openedIds.has(first.id) ? copies.map(renderChange) : null}
        </div>
      ),
    );

  const isOpenStatus = (status: ChangeRequestVO["status"]) =>
    status === "in_review" || status === "changes_requested" || status === "approved";
  const openCreated = activeChangeRequests.filter((changeRequest) =>
    isOpenStatus(changeRequest.status),
  );
  const closedCreated = activeChangeRequests.filter(
    (changeRequest) => !isOpenStatus(changeRequest.status),
  );
  const groups: BusabaseListGroup[] =
    list === "created"
      ? [
          {
            count: openCreated.length,
            items: renderRows(openCreated),
            title: messages.inbox.openChangeRequests,
          },
          {
            count: closedCreated.length,
            items: renderRows(closedCreated),
            title: messages.inbox.closedChangeRequests,
          },
        ]
      : [
          {
            count: activeChangeRequests.length,
            items: renderRows(activeChangeRequests),
          },
        ];

  return (
    <ListPage
      empty={
        by ? (
          <NothingMatches onClear={() => setBy(null)} />
        ) : (
          <EmptyState
            action={emptyGuide}
            body={messages.inbox.emptyBody}
            title={fmt(messages.inbox.empty, {
              label: changeListLabel(messages, waitingCopy, list),
            })}
          />
        )
      }
      groups={groups}
      header={
        <ListHeader
          onSelectAll={(all) => setSelectedIds(new Set(all ? tickableIds : []))}
          pile={pile}
          selectable={selectable ? tickableIds.length : 0}
          selected={selected.length}
          total={snapshotQuery.data?.total ?? 0}
        />
      }
      pagination={
        <RecordsPaginationBar
          isFetching={snapshotQuery.isFetching}
          isLoading={snapshotQuery.isLoading}
          onPageChange={(next) => setPagination(next)}
          onPageSizeChange={(next) => {
            setPagination(1, next);
          }}
          onRetry={() => void snapshotQuery.refetch()}
          page={snapshotQuery.data?.page ?? page}
          pageSize={pageSize}
          pageSizeOptions={INBOX_PAGE_SIZES}
          total={snapshotQuery.data?.total ?? 0}
          totalPages={snapshotQuery.data?.totalPages ?? 0}
        />
      }
      isLoading={snapshotQuery.isLoading}
      isError={snapshotQuery.isError}
      errorBody={snapshotQuery.error instanceof Error ? snapshotQuery.error.message : undefined}
      onRetry={() => void snapshotQuery.refetch()}
      toolbar={
        <>
          <ChangeListTabs
            active={list}
            narrowed={by ? { counts: snapshotQuery.data?.counts } : undefined}
            orpc={orpc}
          />
          {list === "created" || selected.length > 0 ? null : (
            <PersonFilter onChange={setBy} orpc={orpc} value={by ?? null} />
          )}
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
          <Link className="underline underline-offset-2" href={changeListHref("review")}>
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
  queueContext: ChangeQueueContext;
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

function ReviewChangeRequestRow({
  changeRequest,
  queueContext,
}: {
  changeRequest: ChangeRequestVO;
  queueContext: ChangeQueueContext;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const updatedAt = formatListTime(changeRequest.updatedAt, locale);
  const statusLabel = changeRequestStatusLabel(changeRequest.status, messages);
  // Where a list holds one status only, its name says it already.
  const isMixedList = queueContext.list === "created" || Boolean(queueContext.pile);
  const showsStatus = isMixedList && changeRequest.status !== "in_review";
  const changed = getChangedFields(changeRequest);
  const changedFields = changed.names.slice(0, MAX_CHANGED_FIELDS);
  const hasMoreFields = changed.names.length > changedFields.length || !changed.isComplete;
  const message = getChangeRequestMessage(changeRequest);
  const submissionIdentity = resolveSubmissionIdentity(
    changeRequest.submittedByUser,
    changeRequest.submittedBy,
    changeRequest.sourceAttribution,
    messages,
  );
  const href = useHrefWithCurrentSearch(
    `/inbox/${changeRequest.id}?${writeChangeQueue("", queueContext)}&inboxItem=${encodeURIComponent(changeRequest.id)}`,
  );

  return (
    <Link
      className="group relative grid min-h-14 items-center gap-2 py-2.5 pr-3 pl-5 transition-colors hover:bg-accent/25 md:grid-cols-[minmax(0,1fr)_220px]"
      data-testid="change-request-row"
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
          {isDestructiveChangeRequest(changeRequest) ? (
            <span className="shrink-0 rounded-md border border-review/35 bg-review/17 px-1.5 py-0.5 font-medium text-[11px] text-review-strong dark:text-review-soft">
              {messages.operation.destructive}
            </span>
          ) : null}
        </div>
        {message ? (
          <div className="mt-0.5 truncate text-muted-foreground text-xs">
            {markdownOneLine(message)}
          </div>
        ) : null}
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <span className="truncate">{getChangeRequestScopeName(changeRequest, messages)}</span>
          <span>·</span>
          {changedFields.length > 0 ? (
            <>
              <span className="max-w-full truncate">
                {fmt(messages.operation.changedFields, {
                  fields: `${changedFields.join(messages.operation.listSeparator)}${hasMoreFields ? "…" : ""}`,
                })}
              </span>
              <span>·</span>
            </>
          ) : null}
          <SourceAttributionInline
            channelLabel={submissionIdentity.channelLabel}
            className="min-w-0 truncate"
            credentialLabel={submissionIdentity.credentialLabel}
            owner={
              <PersonLink person={changeRequest.submittedByUser} within>
                {submissionIdentity.ownerLabel}
              </PersonLink>
            }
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
        {showsStatus ? (
          <span className="min-w-0 truncate">
            {changeRequest.status === "approved"
              ? getChangeRequestReviewMessage(changeRequest, messages)
              : statusLabel}
          </span>
        ) : null}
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
