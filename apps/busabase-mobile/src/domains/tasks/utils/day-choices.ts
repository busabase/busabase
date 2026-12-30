import { addDays, daysBetween, type TaskDays } from "busabase-core/domains/tasks/utils/task-days";
import { describeDay, localDay } from "busabase-core/domains/tasks/utils/task-view";

export const NO_DAY = "none";

interface DayChoice {
  id: string;
  name: string;
}

/** The next weeks as a list to tap: a phone needs no calendar for "by Friday". */
export const dayChoices = (
  now: Date,
  locale: string,
  noDay: string,
  /** The day it has now, when that is further away or already over. */
  current: string | null = null,
  length = 31,
): DayChoice[] => {
  return listDays(daysFrom(localDay(now), length), now, locale, noDay, current);
};

const daysFrom = (first: string, length: number): string[] =>
  Array.from({ length }, (_, offset) => addDays(first, offset));

const listDays = (
  days: string[],
  now: Date,
  locale: string,
  noDay: string,
  current: string | null,
): DayChoice[] => {
  if (current && !days.includes(current)) days.push(current);
  days.sort();
  const date = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return [
    { id: NO_DAY, name: noDay },
    ...days.map((day) => {
      const near = describeDay(day, locale, now);
      const exact = date.format(new Date(`${day}T00:00:00Z`));
      // Another year is part of the date already, so that is not said twice.
      return { id: day, name: near.includes(exact) ? near : `${near} · ${exact}` };
    }),
  ];
};

/** The first day of something that takes several: the weeks up to the last one, from today on. */
export const firstDayChoices = (
  now: Date,
  locale: string,
  noDay: string,
  { dueDate, startDate }: TaskDays,
): DayChoice[] => {
  if (!dueDate) return listDays([], now, locale, noDay, startDate);
  const today = localDay(now);
  const month = addDays(dueDate, -30);
  const first = month > today ? month : today;
  const length = Math.max(0, daysBetween(first, dueDate) + 1);
  return listDays(daysFrom(first, length), now, locale, noDay, startDate);
};

/** Whether there is a day to choose before the last one, on a server that keeps it. */
export const canHaveFirstDay = (
  { dueDate, startDate }: Pick<TaskDays, "dueDate"> & Partial<TaskDays>,
  now: Date,
): boolean =>
  // An older server does not name it at all.
  startDate !== undefined && dueDate !== null && (startDate !== null || dueDate > localDay(now));
