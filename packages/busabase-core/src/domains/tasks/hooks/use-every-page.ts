"use client";

import { hashKey, type QueryKey, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";

const PAGE_SIZE = 100;
/** A month rarely has a hundred. Past five hundred the calendar says that it stops. */
const MOST_PAGES = 5;

export interface PageInput {
  page: number;
  pageSize: number;
}
export interface PageOf<T> extends PageInput {
  items: T[];
  total: number;
  /** Something that belongs to it could not be read. */
  isPartly?: boolean;
}

const listOf = (queryKey: QueryKey) => hashKey(queryKey.slice(0, -1));

/**
 * Reads one page after the other: a calendar has no button for the next one. The
 * key ends with the days. While others are read, those before stay in sight, but
 * never those of another list: what is only the reader's would stand among everybody's.
 */
export function useEveryPage<T>(
  queryKey: QueryKey,
  read: (input: PageInput) => Promise<PageOf<T>>,
) {
  const {
    data,
    error,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetching,
    isFetchingNextPage,
    isPending,
    isPlaceholderData,
    refetch,
  } = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => read({ page: pageParam, pageSize: PAGE_SIZE }),
    initialPageParam: 1,
    getNextPageParam: ({ page, pageSize, total }: PageOf<T>) =>
      page * pageSize < total && page < MOST_PAGES ? page + 1 : undefined,
    placeholderData: (before, query) =>
      query && listOf(query.queryKey) === listOf(queryKey) ? before : undefined,
  });
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isError, isFetchingNextPage]);
  const items = data?.pages.flatMap((page) => page.items) ?? [];
  // What stands in for the answer says nothing about it, least of all "none".
  const isReading = !isError && (isPending || isPlaceholderData || hasNextPage);
  return {
    items,
    isReading,
    /** Also while the same days are read again. */
    isFetching,
    /** There are more than it reads. */
    isCut: !isReading && !isError && items.length < (data?.pages.at(-1)?.total ?? 0),
    isPartly: data?.pages.some((page) => page.isPartly) ?? false,
    error,
    retry: () => void refetch(),
  };
}
