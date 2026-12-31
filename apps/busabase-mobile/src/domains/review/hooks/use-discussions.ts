import { useInfiniteQuery } from "@tanstack/react-query";
import type { DiscussionPageVO, DiscussionVO } from "busabase-contract/types";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";

const PAGE_SIZE = 25;

/** The discussions somebody takes part in, or those still open, whatever they are about. */
export function useDiscussions(view: "joined" | "open", { enabled }: { enabled: boolean }) {
  const buda = useBusabaseOrpc();
  const queryKey = [buda?.scopeKey ?? "no-connection", "discussions", view];
  useMobileQueryRecovery(enabled && buda ? [queryKey] : []);

  const query = useInfiniteQuery<DiscussionPageVO, Error, DiscussionVO[], unknown[], number>({
    queryKey,
    enabled: enabled && buda !== null,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      if (!buda) throw new Error("Not connected");
      return buda.client.comments.listDiscussions({ page: pageParam, pageSize: PAGE_SIZE, view });
    },
    getNextPageParam: ({ hasMore }, pages) => (hasMore ? pages.length + 1 : undefined),
    // Something said meanwhile moves a discussion up, onto a page that was read already.
    select: ({ pages }) => [
      ...new Map(pages.flatMap(({ items }) => items).map((item) => [item.id, item])).values(),
    ],
  });

  return {
    items: query.data ?? [],
    error: query.error,
    hasMore: query.hasNextPage,
    loading: query.isLoading,
    loadingMore: query.isFetchingNextPage,
    refreshing: query.isRefetching,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    refetch: () => void query.refetch(),
  };
}
