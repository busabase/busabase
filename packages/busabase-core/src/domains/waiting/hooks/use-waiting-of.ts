"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { waitingMessages } from "../../../i18n/waiting";
import {
  isCut,
  kindsOf,
  type WaitingArea,
  waitingHereInput,
  waitingOf,
} from "../utils/waiting-view";
import { useWaiting } from "./use-waiting";

/** How the areas are called: as the page that has them. */
export const useAreaNames = (): Record<WaitingArea, string> => {
  const { nav } = useCoreI18n();
  const { other } = waitingMessages[useCoreLocale()];
  return { tasks: nav.tasks, changes: nav.changeRequests, comments: nav.comments, other };
};

/**
 * What waits for the reader, all of it or one area. It is the list that every page
 * reads, so its number and its rows are the same wherever they stand. Whoever has
 * more waiting than that list holds gets the first ones of the area.
 */
export const useWaitingOf = (
  orpc: BusabaseQueryUtils,
  area: WaitingArea | null,
): Pick<ReturnType<typeof useWaiting>, "error" | "isError" | "isPending" | "refetch"> & {
  /** Null on a server that is older than this list. */
  waiting: WaitingVO | null | undefined;
  items: WaitingItemVO[];
  /** How many there are, `items` or more. */
  count: number;
  /** There are none, and some may be missing. */
  isUnknown: boolean;
} => {
  const { data: waiting, error, isError, isPending, refetch } = useWaiting(orpc);
  const own = useQuery({
    ...orpc.waiting.list.queryOptions({
      input: { ...waitingHereInput(), kinds: kindsOf(area ?? "other") },
    }),
    enabled: area !== null && isCut(waiting),
  });
  return { ...waitingOf(waiting, area, own.data), error, isError, isPending, refetch, waiting };
};
