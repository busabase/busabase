/** The days of a task: the last one, and the first one when it takes several. Pure; days compare as text. */

export interface TaskDays {
  startDate: string | null;
  dueDate: string | null;
}

export type DaysChange = Partial<TaskDays> & { timeZone?: string };

const DAY_MS = 86_400_000;
const time = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export const addDays = (day: string, count: number): string =>
  new Date(time(day) + count * DAY_MS).toISOString().slice(0, 10);

/** 0 on the same day. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((time(to) - time(from)) / DAY_MS);

/** Why these two cannot go together; null when they can. */
export const whyNotDays = ({ dueDate, startDate }: TaskDays): string | null => {
  if (!startDate) return null;
  if (!dueDate) return "A task with a first day (startDate) needs a last one (dueDate)";
  return startDate > dueDate ? "The first day (startDate) is after the last one (dueDate)" : null;
};

/** One day is the last day alone, so that it is kept in one way only. */
export const tidyDays = ({ dueDate, startDate }: TaskDays): TaskDays => ({
  dueDate,
  startDate: startDate === dueDate ? null : startDate,
});

/**
 * What a change makes of them. Only what is given changes, except that a last
 * day before the first one takes the first along: it still takes as many days.
 */
export const changeDays = (
  before: TaskDays,
  change: { startDate?: string | null; dueDate?: string | null },
): TaskDays => {
  const dueDate = change.dueDate === undefined ? before.dueDate : change.dueDate;
  if (change.startDate !== undefined) return tidyDays({ dueDate, startDate: change.startDate });
  if (!dueDate || !before.startDate || !before.dueDate) return { dueDate, startDate: null };
  return tidyDays({
    dueDate,
    startDate:
      before.startDate > dueDate
        ? addDays(dueDate, -daysBetween(before.startDate, before.dueDate))
        : before.startDate,
  });
};

/**
 * Only what they changed: somebody else may have moved the other end since. The
 * zone belongs to the last day, so it stays unless that one is chosen anew.
 */
export const daysChange = (before: TaskDays, after: TaskDays, timeZone: string): DaysChange => {
  const { dueDate, startDate } = after;
  if (dueDate === before.dueDate) return { startDate };
  const zone = dueDate ? { timeZone } : {};
  return changeDays(before, { dueDate }).startDate === startDate
    ? { dueDate, ...zone }
    : { startDate, dueDate, ...zone };
};
