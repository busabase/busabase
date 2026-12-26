import {
  keepPreviousData,
  skipToken,
  useInfiniteQuery,
  useIsFetching,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getVisibleViewFieldSlugs } from "busabase-contract/types";
import { useRecordFind } from "busabase-core/dashboard/use-record-find";
import { orderGridGroups, resolveViewGrouping } from "busabase-core/dashboard/view-grouping";
import {
  buildSummaryAggregates,
  type ResolvedFieldSummary,
  resolveViewFieldSummaries,
} from "busabase-core/dashboard/view-summaries";
import { useCallback, useMemo, useState } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { invalidateMobileWorkspaceQueries } from "~/domains/workspace/utils/mobile-query-recovery";
import { orderViews, resolveActiveView } from "../utils/base-views";
import {
  FIRST_RECORD_PAGE,
  fetchRecordPage,
  nextRecordPageParam,
  RECORDS_PAGE_SIZE,
  type RecordPageParam,
  recordsForDisplay,
  recordTotalFromPages,
} from "../utils/record-pagination";
import { useViewBuckets } from "./use-view-buckets";

export type BaseDisplayMode = "list" | "table";

const NO_SUMMARIES: ReadonlyMap<string, ResolvedFieldSummary> = new Map();

export function useBaseDetailController(slug: string) {
  const busabase = useBusabaseOrpc();
  const queryClient = useQueryClient();
  // The view the user picked. `null` = not picked yet → the Base's first view.
  const [selectedViewId, setSelectedViewId] = useState<string | null>(null);
  // A committed find; the box's draft debounces into it (same hook as the web).
  const [find, setFind] = useState({ query: "", fieldId: "" });
  const [viewPickerOpen, setViewPickerOpen] = useState(false);
  const [displayMode, setDisplayMode] = useState<BaseDisplayMode>("list");
  const [actionsOpen, setActionsOpen] = useState(false);

  const basesQuery = useQuery(
    busabase
      ? busabase.orpc.bases.list.queryOptions({ input: {} })
      : { queryKey: ["no-connection", "bases", "list"], queryFn: skipToken },
  );
  const base = useMemo(
    () => basesQuery.data?.find((item) => item.slug === slug) ?? null,
    [basesQuery.data, slug],
  );

  const viewsQuery = useQuery(
    busabase && base
      ? busabase.orpc.bases.listViews.queryOptions({ input: { baseId: base.id } })
      : { queryKey: ["no-connection", "views", slug], queryFn: skipToken },
  );
  const views = useMemo(() => orderViews(viewsQuery.data ?? []), [viewsQuery.data]);
  // Every Base has at least one saved view and opens on its first (leftmost)
  // one — there is no unsaved "All" option. `null` only for a Base with no
  // views at all, which then lists every record unfiltered rather than crash.
  const activeView = resolveActiveView(views, selectedViewId);
  const activeViewId = activeView?.id ?? null;
  // Records wait for the view list: fetching before it arrives would load the
  // unfiltered Base first and then refetch for the first view — a flash of the
  // wrong rows. A failed view list still settles, falling back to all records.
  const viewsSettled = Boolean(base) && !viewsQuery.isPending;
  const calendarVisible = activeView?.type === "calendar";
  const boardVisible = activeView?.type === "kanban";
  // Calendar pages its own month window, so find stays with the list, table and gallery.
  const findScope =
    base && viewsSettled && !calendarVisible ? `${base.id}:${activeViewId ?? ""}` : null;
  const findControl = useRecordFind({ value: find, scope: findScope, onCommit: setFind });
  const findInput = findScope ? findControl.input : undefined;
  // A find belongs to the view it was typed in; switching views starts clean.
  const setActiveViewId = useCallback((viewId: string | null) => {
    setSelectedViewId(viewId);
    setFind((current) => (current.query ? { query: "", fieldId: "" } : current));
  }, []);
  const visibleFields = useMemo(() => {
    const allFields = base?.fields ?? [];
    if (!activeView) return allFields;
    return getVisibleViewFieldSlugs(activeView.config, allFields)
      .map((fieldSlug) => allFields.find((field) => field.slug === fieldSlug))
      .filter((field): field is NonNullable<typeof field> => Boolean(field));
  }, [base?.fields, activeView]);
  // Grouping and column summaries belong to a saved table view, under the web's own rules.
  const grouping = useMemo(
    () => resolveViewGrouping(activeView, base?.fields ?? []),
    [activeView, base?.fields],
  );
  const summaries = useMemo(
    () =>
      resolveViewFieldSummaries(
        activeView?.type === "table" ? activeView.config : undefined,
        visibleFields,
      ),
    [activeView, visibleFields],
  );
  const aggregates = useMemo(() => buildSummaryAggregates(summaries.values()), [summaries]);
  const bucketScope = { baseId: base?.id, viewId: activeViewId, aggregates, find: findInput };
  const groupBuckets = useViewBuckets({
    ...bucketScope,
    fieldSlug: grouping?.field.slug,
    enabled: viewsSettled && grouping !== null,
  });
  const summaryBuckets = useViewBuckets({
    ...bucketScope,
    enabled: viewsSettled && aggregates.length > 0,
  });
  // A server that cannot group shows the plain list, as it did before.
  const activeGrouping = groupBuckets.unsupported ? null : grouping;
  const groupsData = groupBuckets.query.data;
  const groups = useMemo(
    () =>
      activeGrouping && groupsData ? orderGridGroups(activeGrouping, groupsData.groups) : null,
    [activeGrouping, groupsData],
  );
  // The board, the calendar and a grouped table each read their own slices of the view.
  const listVisible = !calendarVisible && !boardVisible && !activeGrouping;
  const recordsQueryKey = [
    busabase?.scopeKey ?? "no-connection",
    "base-records",
    base?.id,
    activeViewId,
    RECORDS_PAGE_SIZE,
    findInput ?? null,
  ];

  // The active View is part of the key AND part of the request: the server
  // filters and sorts by it before computing totals and slicing pages, so a
  // different View is a different result set, not a narrowing of this one.
  const recordsQuery = useInfiniteQuery({
    queryKey: recordsQueryKey,
    queryFn:
      busabase && base && viewsSettled && listVisible
        ? ({ pageParam }: { pageParam: RecordPageParam }) =>
            fetchRecordPage(busabase.client.records, base.id, activeViewId, pageParam, findInput)
        : skipToken,
    initialPageParam: FIRST_RECORD_PAGE,
    getNextPageParam: nextRecordPageParam,
    // Keep the rows on screen while the next find loads instead of blanking the list.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[3] === activeViewId ? keepPreviousData(previous) : undefined,
  });
  useMobileQueryRecovery(
    busabase
      ? [
          busabase.orpc.bases.list.queryOptions({ input: {} }).queryKey,
          ...(base
            ? [busabase.orpc.bases.listViews.queryOptions({ input: { baseId: base.id } }).queryKey]
            : []),
          ...(listVisible && base ? [recordsQueryKey] : []),
        ]
      : [],
  );
  const calendarFetching = useIsFetching({
    queryKey: [busabase?.scopeKey ?? "no-connection", "base-calendar-range", base?.id],
  });
  // Re-reads of slices already on screen: not a first load, and not "load more".
  const sliceRefreshing = useIsFetching({
    queryKey: [busabase?.scopeKey ?? "no-connection", "base-records", base?.id],
    predicate: (query) => query.state.data !== undefined && !query.state.fetchMeta?.fetchMore,
  });
  const sliceFetching = useIsFetching({
    queryKey: [busabase?.scopeKey ?? "no-connection", "base-records", base?.id],
  });
  const records = useMemo(() => {
    const pages = recordsQuery.data?.pages ?? [];
    // Still scoped to this Base: `records.list` may span the space when the
    // fallback path runs, and a stale page from a previous Base must not leak
    // into this one.
    const scoped = pages.map((page) => ({
      ...page,
      records: page.records.filter((record) => record.baseId === base?.id),
    }));
    return recordsForDisplay(scoped, activeView?.config);
  }, [recordsQuery.data, base?.id, activeView]);
  const recordTotal = useMemo(
    () => recordTotalFromPages(recordsQuery.data?.pages ?? []),
    [recordsQuery.data],
  );
  const previewFields = useMemo(() => {
    const primaryFieldId = base?.fields[0]?.id;
    return visibleFields.filter((field) => field.id !== primaryFieldId);
  }, [base?.fields, visibleFields]);

  const refresh = () => {
    if (!busabase) return;
    invalidateMobileWorkspaceQueries(queryClient, busabase.scopeKey, [
      busabase.orpc.bases.list.key(),
      busabase.orpc.bases.listViews.key(),
      [busabase.scopeKey, "base-records", base?.id],
      [busabase.scopeKey, "base-calendar-range", base?.id],
    ]);
  };

  return {
    actionsOpen,
    activeView,
    base,
    basesQuery,
    displayMode,
    // A board and a group report their own failures next to what failed.
    error:
      basesQuery.error ??
      (activeGrouping ? groupBuckets.query.error : listVisible ? recordsQuery.error : null),
    loading:
      basesQuery.isLoading ||
      (Boolean(base) &&
        (!viewsSettled ||
          (listVisible && recordsQuery.isPending) ||
          (activeGrouping !== null && groupBuckets.query.isPending))),
    refreshing:
      basesQuery.isRefetching ||
      viewsQuery.isRefetching ||
      (recordsQuery.isRefetching && !recordsQuery.isPlaceholderData) ||
      (!listVisible && sliceRefreshing > 0) ||
      calendarFetching > 0,
    find: findControl,
    findEnabled: Boolean(findScope),
    findActive: Boolean(findInput),
    findInput,
    finding:
      findControl.isPending ||
      (recordsQuery.isFetching && recordsQuery.isPlaceholderData) ||
      (!listVisible && Boolean(findInput) && sliceFetching > 0),
    grouping: activeGrouping,
    groups,
    listVisible,
    previewFields,
    records,
    recordsQuery,
    recordTotal,
    refresh,
    selectedViewId: activeViewId,
    selectedViewLabel: activeView?.name ?? "",
    setActionsOpen,
    setActiveViewId,
    setDisplayMode,
    setViewPickerOpen,
    summaries: summaryBuckets.unsupported ? NO_SUMMARIES : summaries,
    summaryBucket: summaryBuckets.query.data
      ? (summaryBuckets.query.data.groups[0] ?? { count: 0 })
      : undefined,
    summaryFailed: summaryBuckets.query.isError,
    viewPickerOpen,
    views,
  };
}

export type BaseDetailController = ReturnType<typeof useBaseDetailController>;
