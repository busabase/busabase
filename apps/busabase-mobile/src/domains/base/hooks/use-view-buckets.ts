import { skipToken, useQuery } from "@tanstack/react-query";
import type { SummaryAggregate } from "busabase-core/dashboard/view-summaries";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import type { RecordFind } from "../utils/record-pagination";

interface ViewBucketsScope {
  baseId: string | undefined;
  viewId: string | null;
  /** The field to group by; leave it out to aggregate the whole view as one bucket. */
  fieldSlug?: string;
  aggregates: SummaryAggregate[];
  find?: RecordFind;
  enabled: boolean;
}

/**
 * Exact counts and aggregates for a view, computed by the server over every
 * record it holds, never over the rows this phone has loaded.
 *
 * With a group field, a failed aggregate falls back to counts alone: the groups
 * and their records stay usable and only the summaries go missing. `unsupported`
 * means the server predates the route, so the caller shows the plain list.
 */
export function useViewBuckets({
  baseId,
  viewId,
  fieldSlug,
  aggregates,
  find,
  enabled,
}: ViewBucketsScope) {
  const busabase = useBusabaseOrpc();
  const queryKey = [
    busabase?.scopeKey ?? "no-connection",
    "base-records",
    baseId,
    viewId,
    "buckets",
    fieldSlug ?? null,
    aggregates,
    find ?? null,
  ];
  const active = Boolean(busabase && baseId && enabled);
  const query = useQuery({
    queryKey,
    queryFn:
      busabase && baseId && enabled
        ? async () => {
            const scope = {
              baseId,
              ...(viewId ? { viewId } : {}),
              ...(fieldSlug ? { fieldSlug } : {}),
              ...(find ? { find } : {}),
            };
            if (aggregates.length === 0) return busabase.client.records.groupBy(scope);
            try {
              return await busabase.client.records.groupBy({ ...scope, aggregates });
            } catch (aggregateError) {
              if (!fieldSlug || isMissingRouteError(aggregateError)) throw aggregateError;
              return busabase.client.records.groupBy(scope).catch(() => {
                throw aggregateError;
              });
            }
          }
        : skipToken,
    retry: (count, error) => count < 1 && !isMissingRouteError(error),
    // Keep the groups on screen while the next find loads, but never another view's.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === baseId && previousQuery?.queryKey[3] === viewId
        ? previous
        : undefined,
  });
  useMobileQueryRecovery(active ? [queryKey] : []);
  return { query, unsupported: Boolean(query.error && isMissingRouteError(query.error)) };
}
