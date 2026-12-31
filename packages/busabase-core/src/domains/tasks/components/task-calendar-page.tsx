"use client";

import type { QueryKey } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Partly } from "../../waiting/components/waiting-row";
import { type PageInput, type PageOf, useEveryPage } from "../hooks/use-every-page";
import { useKept } from "../hooks/use-kept";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useCalendarStart, useOpenTask } from "../hooks/use-task-layout";
import { weeksFrom } from "../utils/calendar-layout";
import { addDays, type DaysChange } from "../utils/task-days";
import { fill, localDay } from "../utils/task-view";
import { type CalendarEntry, TaskCalendar } from "./task-calendar";
import { Folded, LoadProblem } from "./task-page-parts";

interface DayFilter {
  from?: string;
  to?: string;
  undated?: boolean;
}

/** What stands over the calendar. It is still handed over while it closes. */
export interface Opened<T> {
  id: string;
  isOpen: boolean;
  /** It is not in the calendar any more: finished, or on a day further away. */
  isGone: boolean;
  onClose: () => void;
  /** As the calendar had it last. Not there when only the address names it. */
  task: T | null;
}

interface Props<T> {
  /** Everything that a change to these tasks makes out of date starts with it. */
  queryKey: QueryKey;
  /** Open tasks only: what is finished takes no room on a day. */
  read: (input: DayFilter & PageInput) => Promise<PageOf<T>>;
  /** Resolves once the lists were read again, also when it failed. */
  onMove: (task: T, change: DaysChange) => Promise<unknown>;
  toEntry: (task: T) => CalendarEntry;
  renderRow: (task: T, onOpen: () => void) => ReactNode;
  renderOpened: (opened: Opened<T>) => ReactNode;
  /** Beside the name of the months. */
  children?: ReactNode;
}

/** The calendar with what it shows: the weeks, what has no day, and what is late. */
export function TaskCalendarPage<T extends { id: string; overdue: boolean }>({
  children,
  onMove,
  queryKey,
  read,
  renderOpened,
  renderRow,
  toEntry,
}: Props<T>) {
  const { copy } = useTaskCopy();
  const { setStart, start } = useCalendarStart();
  const weeks = weeksFrom(start);
  const filters = {
    dated: { from: weeks[0]?.[0], to: weeks.at(-1)?.[6] },
    undated: { undated: true },
    // Begun by yesterday, and some of it is still going on.
    begun: { to: addDays(localDay(new Date()), -1) },
  };
  const useDays = (filter: DayFilter) =>
    useEveryPage([...queryKey, "calendar", filter], (page) => read({ ...filter, ...page }));
  const dated = useDays(filters.dated);
  const undated = useDays(filters.undated);
  const begun = useDays(filters.begun);

  const tasks = [...dated.items, ...undated.items];
  const overdue = begun.items.filter((task) => task.overdue);
  const failed = [dated, undated].find(({ error }) => error);
  const partly = [dated, undated, begun].filter(
    (list) => list.isPartly || (list === begun && list.error),
  );
  const { openId, setOpenId } = useOpenTask();
  const shownId = useKept(openId);
  const found = [...tasks, ...begun.items].find(({ id }) => id === openId);
  const kept = useKept(found);
  const isSettled = ![dated, undated, begun].some((list) => list.isReading || list.isFetching);
  const rows = (some: readonly T[]) => (
    <ul className="grid gap-2">{some.map((task) => renderRow(task, () => setOpenId(task.id)))}</ul>
  );

  return (
    <div className="grid gap-4">
      {overdue.length > 0 ? (
        <Folded count={overdue.length} name="overdue" title={copy.pastTheirDay}>
          {rows(overdue)}
        </Folded>
      ) : null}
      {failed ? (
        <LoadProblem error={failed.error} onRetry={failed.retry} />
      ) : partly.length > 0 ? (
        <Partly
          onRetry={() => {
            for (const list of partly) list.retry();
          }}
        />
      ) : null}
      <TaskCalendar
        entries={tasks.map(toEntry)}
        isCovered={openId !== null}
        isReading={dated.isReading || undated.isReading}
        onMove={async (id, change) => {
          const task = tasks.find((one) => one.id === id);
          if (task) await onMove(task, change);
        }}
        onOpen={setOpenId}
        onTurn={setStart}
        renderRows={(ids) => rows(tasks.filter(({ id }) => ids.has(id)))}
        weeks={weeks}
      >
        {children}
      </TaskCalendar>
      {dated.isCut || undated.isCut ? (
        <p className="text-muted-foreground text-sm">
          {fill(copy.calendarCut, { count: Math.max(dated.items.length, undated.items.length) })}
        </p>
      ) : null}
      {shownId
        ? renderOpened({
            id: shownId,
            isOpen: openId !== null,
            isGone: openId !== null && !found && isSettled,
            onClose: () => setOpenId(null),
            task: kept?.id === shownId ? kept : null,
          })
        : null}
    </div>
  );
}
