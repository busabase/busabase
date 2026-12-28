import { skipToken, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { useI18n } from "~/i18n";
import { type ActivityEvent, buildActivityEvents } from "../types/activity-events";

/**
 * The Activity timeline, shared by the Activity screen and Home's "Recent
 * activity" preview. The server merges the event sources before pagination, so
 * mobile never downloads the full change-request, record, and audit tables.
 */
export function useActivityFeed(limit: number) {
  const buda = useBusabaseOrpc();
  const { locale } = useI18n();
  const queryKey = [buda?.scopeKey ?? "no-connection", "activity", "preview", limit, locale];
  useMobileQueryRecovery(buda ? [queryKey] : []);

  return useQuery<ActivityEvent[]>({
    queryKey,
    queryFn: buda
      ? async () => {
          const page = await buda.client.activity.listPaged({ limit });
          return buildActivityEvents(page.items, locale);
        }
      : skipToken,
  });
}

export function useInfiniteActivityFeed(pageSize: number) {
  const buda = useBusabaseOrpc();
  const { locale } = useI18n();
  const queryKey = [buda?.scopeKey ?? "no-connection", "activity", "paged", pageSize, locale];
  useMobileQueryRecovery(buda ? [queryKey] : []);

  return useInfiniteQuery({
    queryKey,
    queryFn: buda
      ? async ({ pageParam }) => {
          const page = await buda.client.activity.listPaged({
            cursor: pageParam,
            limit: pageSize,
          });
          return {
            events: buildActivityEvents(page.items, locale),
            nextCursor: page.nextCursor,
          };
        }
      : skipToken,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

/**
 * One record's own history, newest first, a page at a time — the mobile side of
 * web's record Activity page (`activity.listForRecordPaged`).
 *
 * A server that predates that route answers NOT_FOUND; it still has the older
 * unpaged `activity.listForRecord`, so this falls back to one bounded page of it
 * rather than showing nothing. (NOT_FOUND here is ambiguous with "no such
 * record" — the fallback then fails too, and that error surfaces.)
 */
export function useInfiniteRecordActivity(recordId: string, pageSize: number) {
  const buda = useBusabaseOrpc();
  const { locale } = useI18n();
  const queryKey = [
    buda?.scopeKey ?? "no-connection",
    "activity",
    "record",
    recordId,
    pageSize,
    locale,
  ];
  useMobileQueryRecovery(buda && recordId ? [queryKey] : []);

  return useInfiniteQuery({
    queryKey,
    queryFn:
      buda && recordId
        ? async ({ pageParam }) => {
            try {
              const page = await buda.client.activity.listForRecordPaged({
                recordId,
                limit: pageSize,
                cursor: pageParam,
              });
              return {
                events: buildActivityEvents(page.items, locale),
                nextCursor: page.nextCursor,
              };
            } catch (caught) {
              if (pageParam !== undefined || !isMissingRouteError(caught)) throw caught;
              const items = await buda.client.activity.listForRecord({ recordId, limit: 100 });
              return { events: buildActivityEvents(items, locale), nextCursor: null };
            }
          }
        : skipToken,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}
