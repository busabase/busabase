import { skipToken, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import {
  bucketCountLabel,
  bucketRecords,
  fetchBucketPage,
  nextBucketPage,
  type RecordBucketScope,
} from "../utils/record-buckets";

/**
 * The records of one board column or one group, paged on their own. Nothing is
 * read while `enabled` is false, so a folded group costs no request.
 *
 * The key sits under the Base's `base-records` prefix, so whatever refreshes the
 * plain list after an edit refreshes these too: a record that changed column moves.
 */
export function useBucketRecords(scope: RecordBucketScope, enabled = true) {
  const busabase = useBusabaseOrpc();
  const { baseId, viewId, filter, find } = scope;
  const queryKey = [
    busabase?.scopeKey ?? "no-connection",
    "base-records",
    baseId,
    viewId,
    "bucket",
    filter,
    find ?? null,
  ];
  const query = useInfiniteQuery({
    queryKey,
    queryFn:
      busabase && enabled
        ? ({ pageParam }: { pageParam: number }) =>
            fetchBucketPage(busabase.client.records, scope, pageParam)
        : skipToken,
    initialPageParam: 1,
    getNextPageParam: nextBucketPage,
  });
  useMobileQueryRecovery(busabase && enabled ? [queryKey] : []);
  const pages = query.data?.pages;
  const records = useMemo(() => bucketRecords(pages ?? []), [pages]);
  return { query, records, countLabel: bucketCountLabel(pages ?? []) };
}
