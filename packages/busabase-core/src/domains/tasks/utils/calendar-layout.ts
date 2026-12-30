/** Where tasks stand in their weeks. Pure: days are `YYYY-MM-DD` and compare as text. */

import { addDays, daysBetween, type TaskDays } from "./task-days";

export interface DayRange {
  first: string;
  last: string;
}

export interface Bar<T> {
  entry: T;
  /** 0 is the first day of the week, and the topmost line. */
  column: number;
  span: number;
  lane: number;
  /** False where it goes on in the week before or after. */
  startsHere: boolean;
  endsHere: boolean;
}

export const rangeOf = ({ dueDate, startDate }: TaskDays): DayRange | null =>
  dueDate ? { first: startDate ?? dueDate, last: dueDate } : null;

export const isOn = (day: string, { first, last }: DayRange): boolean =>
  first <= day && last >= day;

/** The week a day is in, Sunday first, like the calendar of a table. */
export const weekOf = (day: string): string[] => {
  const start = addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
  return Array.from({ length: 7 }, (_, offset) => addDays(start, offset));
};

/** As many days as the longest month, whichever week they begin in. */
export const WEEKS_SHOWN = 5;

/**
 * The week of this day and the ones after it. Not a month: near its end that is
 * mostly days that are over, and what comes next week is not on it.
 */
export const weeksFrom = (day: string): string[][] =>
  Array.from({ length: WEEKS_SHOWN }, (_, week) => weekOf(addDays(day, week * 7)));

/** Each one keeps to one line of its week; the earliest and longest are on top. */
export const layOutWeek = <T extends { id: string; range: DayRange }>(
  week: readonly string[],
  entries: readonly T[],
): Bar<T>[] => {
  const [opens, closes] = [week[0] as string, week.at(-1) as string];
  /** The last day taken on each line. */
  const taken: string[] = [];
  return entries
    .filter(({ range }) => range.first <= closes && range.last >= opens)
    .sort(
      (a, b) =>
        a.range.first.localeCompare(b.range.first) ||
        b.range.last.localeCompare(a.range.last) ||
        a.id.localeCompare(b.id),
    )
    .map((entry) => {
      const { first, last } = entry.range;
      const [from, to] = [first < opens ? opens : first, last > closes ? closes : last];
      const free = taken.findIndex((day) => day < from);
      const lane = free === -1 ? taken.length : free;
      taken[lane] = to;
      return {
        entry,
        column: daysBetween(opens, from),
        span: daysBetween(from, to) + 1,
        lane,
        startsHere: from === first,
        endsHere: to === last,
      };
    });
};

/** `all` moves it as it is; the other two move one end, and stop at the other end. */
/** What stands under each day in a list: once, on its first day or on the first one shown. */
export const agendaOf = <T extends { range: DayRange }>(
  days: readonly string[],
  all: readonly T[],
) =>
  days
    .map((day, index) => ({
      day,
      here: all.filter(({ range }) => (index ? range.first === day : isOn(day, range))),
    }))
    .filter(({ here }) => here.length > 0);

export type DragPart = "all" | "first" | "last";

export const dragRange = (
  { first, last }: DayRange,
  part: DragPart,
  /** The day it was taken hold of. */
  from: string,
  to: string,
): DayRange => {
  if (part === "first") return { first: to < last ? to : last, last };
  if (part === "last") return { first, last: to > first ? to : first };
  const days = daysBetween(from, to);
  return { first: addDays(first, days), last: addDays(last, days) };
};

/** Where it would stand if it was let go on this day. Null where it cannot be: nothing is due on a day that is over. */
export const dropRange = (
  held: { range: DayRange | null; part: DragPart; from: string },
  day: string,
  today: string,
): DayRange | null => {
  // Without a range it had no day until now.
  const range = held.range
    ? dragRange(held.range, held.part, held.from, day)
    : { first: day, last: day };
  return range.last < today && held.part !== "first" ? null : range;
};

export const toTaskDays = ({ first, last }: DayRange): TaskDays => ({
  startDate: first === last ? null : first,
  dueDate: last,
});
