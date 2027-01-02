import { useInfiniteQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { ACTIVITY_TYPES } from "busabase-contract/contract/activity-types";
import { ChevronDown, Loader2 } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import {
  type ActivityEvent,
  buildActivityEventFromItem,
  withoutRepeats,
} from "../helpers/activity-events";
import {
  ACTIVITY_PARAMS,
  ACTIVITY_PERIODS,
  groupByDay,
  readActivityFilters,
  startOfPeriod,
} from "../helpers/activity-filters";
import { useSearchParams } from "../hooks/use-search-params";
import { ActivityRow } from "./activity";
import {
  ChoiceFilter,
  FilterBar,
  NothingMatches,
  PersonFilter,
  useFilterCopy,
} from "./list-filters";
import { EmptyState } from "./primitives";
import { InboxListSkeleton } from "./skeletons";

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
  const copy = useFilterCopy();
  const { params, setParams } = useSearchParams();
  const { period, person, type } = readActivityFilters(params);
  const isNarrowed = Boolean(period || person || type);
  const clear = () =>
    setParams(Object.fromEntries(Object.values(ACTIVITY_PARAMS).map((key) => [key, null])));
  const filters = {
    actorId: person ?? undefined,
    from: period ? startOfPeriod(period) : undefined,
    type: type ?? undefined,
  };
  const listQuery = useInfiniteQuery({
    ...orpc.activity.listPaged.infiniteOptions({
      input: (pageParam: string | undefined) => ({
        ...filters,
        cursor: pageParam,
        limit: ACTIVITY_PAGE_SIZE,
      }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  });
  const events = useMemo(
    () =>
      withoutRepeats(listQuery.data?.pages.flatMap((page) => page.items) ?? [])
        .map((item) => buildActivityEventFromItem(item, messages))
        .filter((event): event is ActivityEvent => event !== null),
    [listQuery.data, messages],
  );

  const days = groupByDay(events, locale);
  const loadError = presentCoreError(
    messages,
    locale,
    listQuery.error,
    messages.inbox.loadFailedBody,
  );

  return (
    <section className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
      <div className="border-b px-4 py-2 sm:px-5">
        <FilterBar onClear={isNarrowed ? clear : null}>
          <PersonFilter
            onChange={(next) => setParams({ [ACTIVITY_PARAMS.person]: next })}
            orpc={orpc}
            value={person}
          />
          <ChoiceFilter
            all={copy.allTypes}
            label={copy.type}
            name="type"
            onChange={(next) => setParams({ [ACTIVITY_PARAMS.type]: next })}
            options={ACTIVITY_TYPES.map((key) => ({ key, label: copy[key] }))}
            value={type}
          />
          <ChoiceFilter
            all={copy.anyTime}
            label={copy.time}
            name="time"
            onChange={(next) => setParams({ [ACTIVITY_PARAMS.period]: next })}
            options={ACTIVITY_PERIODS.map((key) => ({ key, label: copy[key] }))}
            value={period}
          />
        </FilterBar>
      </div>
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
        ) : days.length > 0 ? (
          <div className="w-full space-y-6">
            {days.map(({ day, items }) => (
              <section data-activity-day="" key={day}>
                <h2 className="mb-1.5 px-2 font-medium text-muted-foreground text-xs">{day}</h2>
                {items.map((event) => (
                  <ActivityRow event={event} key={event.id} />
                ))}
              </section>
            ))}
          </div>
        ) : isNarrowed ? (
          <NothingMatches onClear={clear} />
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
