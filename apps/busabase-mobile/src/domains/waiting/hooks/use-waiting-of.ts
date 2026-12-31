import { skipToken, useQuery } from "@tanstack/react-query";
import type { WaitingItemVO, WaitingVO } from "busabase-contract/domains/waiting/types";
import {
  isCut,
  kindsOf,
  type WaitingArea,
  waitingHereInput,
  waitingOf,
} from "busabase-core/domains/waiting/utils/waiting-view";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { useI18n } from "~/i18n";
import { type useWaiting, useWaitingCopy } from "./use-waiting";

/** How the areas are called: as the screen that has them. */
export function useAreaNames(): Record<WaitingArea, string> {
  const { t } = useI18n();
  const { copy } = useWaitingCopy();
  return {
    tasks: t.nav.tasks,
    changes: t.nav.changeRequests,
    comments: t.nav.comments,
    other: copy.other,
  };
}

/**
 * What waits for the reader, all of it or one area: `waiting` is the one list every
 * screen reads. Whoever has more waiting than it holds gets the first ones of the area.
 */
export function useWaitingOf(
  waiting: ReturnType<typeof useWaiting>,
  area: WaitingArea | null,
): { count: number; isUnknown: boolean; items: WaitingItemVO[] } {
  const buda = useBusabaseOrpc();
  const options =
    buda && area && isCut(waiting.data)
      ? buda.orpc.waiting.list.queryOptions({
          input: { ...waitingHereInput(), kinds: kindsOf(area) },
        })
      : null;
  useMobileQueryRecovery(options ? [options.queryKey] : []);
  const own = useQuery<WaitingVO>(
    options ?? { queryKey: ["no-connection", "waiting-of"], queryFn: skipToken },
  );
  return waitingOf(waiting.data, area, own.data);
}
