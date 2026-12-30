import { type DayRange, rangeOf } from "busabase-core/domains/tasks/utils/calendar-layout";
import { nextDays, nextDaysInput } from "busabase-core/domains/tasks/utils/next-days";
import { localDay } from "busabase-core/domains/tasks/utils/task-view";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { type AnyTask, useYours } from "./use-yours";

export interface NextTask {
  range: DayRange;
  task: AnyTask;
}

/** What the reader has to do with in the next seven days, also what is only theirs. */
export function useNextDays() {
  const today = localDay(new Date());
  const page = useYours(nextDaysInput(today));
  return {
    days: nextDays(today),
    isPartly:
      page.isPartly || Boolean(page.error && !page.data && !isMissingRouteError(page.error)),
    isReading: page.isPending,
    refetch: page.refetch,
    tasks: (page.data?.items ?? []).flatMap((task): NextTask[] => {
      const range = rangeOf(task);
      return range ? [{ range, task }] : [];
    }),
  };
}
