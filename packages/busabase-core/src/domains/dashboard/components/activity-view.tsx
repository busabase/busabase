import { useInfiniteQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { ChevronDown, Loader2 } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { type ActivityEvent, buildActivityEventFromItem } from "../helpers/activity-events";
import { ActivityRow } from "./activity";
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
