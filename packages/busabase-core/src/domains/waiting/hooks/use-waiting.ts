"use client";

import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { WaitingVO } from "busabase-contract/domains/waiting/types";
import { useEffect, useLayoutEffect } from "react";
import { nextDaysFrom, nextDaysInput } from "../../tasks/utils/next-days";
import { localDay } from "../../tasks/utils/task-view";
import {
  type HomeStart,
  isMissingOnServer,
  unassignedInput,
  WAITING_ELSEWHERE_KEY,
  waitingHereInput,
} from "../utils/waiting-view";

const FIVE_MINUTES = 5 * 60 * 1000;
/** After the last of several changes in a row, such as typing. */
const SETTLE_MS = 2500;
/**
 * The side menu and the page both use the list, and the page mounts a moment
 * later. Shorter than `SETTLE_MS`: something just dealt with is never shown on
 * for having been read recently.
 */
const JUST_READ_MS = 2000;

const here = (orpc: BusabaseQueryUtils) =>
  orpc.waiting.list.queryOptions({ input: waitingHereInput() });

/**
 * What waits in this space. `data` is null on a server that is older than this
 * list, which is an answer and not a failure: asking again changes nothing. An
 * error is one that may pass, and what was read before stays.
 */
export const useWaiting = (orpc: BusabaseQueryUtils) => {
  const { queryKey } = here(orpc);
  return useQuery<WaitingVO | null>({
    queryKey,
    queryFn: async ({ signal }) => {
      try {
        return await orpc.waiting.list.call(waitingHereInput(), { signal });
      } catch (error) {
        if (isMissingOnServer(error)) return null;
        throw error;
      }
    },
    staleTime: JUST_READ_MS,
    retry: 1,
  });
};

/**
 * For what is dealt with where `useWaitingCount` cannot see it: a sign-in that ends in
 * another window. Every list, whatever its space or its input.
 */
export const refreshWaiting = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    predicate: ({ queryKey: [path] }) =>
      path === WAITING_ELSEWHERE_KEY || (Array.isArray(path) && path.at(-2) === "waiting"),
  });

/**
 * The number on the Inbox. Mounted for as long as the workbench is, so it also
 * watches for changes made anywhere in it: approving something on its own page
 * takes it off this list, and no page has to know that.
 */
export const useWaitingCount = (
  orpc: BusabaseQueryUtils,
  /** The lists as the server read them for this page, so that nothing on Home moves down. */
  start?: HomeStart | null,
): number => {
  const queryClient = useQueryClient();
  // Not `initialData`: that would be in the server's markup too, where "today" and
  // "5 minutes ago" are the server's and not the reader's.
  useLayoutEffect(() => {
    if (!start) return;
    const { queryKey } = here(orpc);
    if (queryClient.getQueryData(queryKey)) return;
    queryClient.setQueryData(queryKey, start.waiting);
    queryClient.setQueryData(
      orpc.tasks.list.queryKey({ input: unassignedInput() }),
      start.unassigned,
    );
    const today = localDay(new Date());
    const days = start.days && nextDaysFrom(start.days, today);
    if (!days) return;
    const input = nextDaysInput(today);
    queryClient.setQueryData(
      orpc.tasks.list.queryKey({ input: { person: "me", ...input } }),
      days.space,
    );
    queryClient.setQueryData(orpc.personalTasks.list.queryKey({ input }), days.personal);
  }, [orpc, queryClient, start]);
  const { data } = useWaiting(orpc);
  // A server that is older than this list still counts what is in review.
  const inReview = useQuery({
    ...orpc.changeRequests.reviewCount.queryOptions({}),
    enabled: data === null,
  });
  const count = (data === null ? inReview.data?.review : data?.needsYou.count) ?? 0;

  // With nothing waiting there is nothing a change could take off.
  const watches = count > 0;
  useEffect(() => {
    if (!watches) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      clearTimeout(timer);
      timer = setTimeout(
        () => void queryClient.invalidateQueries({ queryKey: orpc.waiting.key() }),
        SETTLE_MS,
      );
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [orpc, queryClient, watches]);
  return count;
};

/**
 * About how many things wait in the reader's other spaces, by space: a count of
 * the main kinds, not their lists (`logic/elsewhere.ts`). Only on Home and when
 * somebody opens the space menu.
 */
export const useWaitingElsewhere = (
  orpc: BusabaseQueryUtils,
  enabled: boolean,
): ReadonlyMap<string, number> => {
  const query = useQuery({
    ...orpc.waiting.list.queryOptions({ input: { scope: "everywhere", limit: 1 } }),
    queryKey: [WAITING_ELSEWHERE_KEY],
    enabled,
    staleTime: FIVE_MINUTES,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return new Map((query.data?.needsYou.inOtherSpaces ?? []).map(({ count, id }) => [id, count]));
};
