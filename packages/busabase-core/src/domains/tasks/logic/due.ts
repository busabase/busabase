/** Due days. A due date is a day in the task's own time zone, not an instant. */

/** Used when nobody said where the day is meant. */
export const FALLBACK_TIME_ZONE = "UTC";

/** The calendar day it is in `timeZone` at `at`, as `YYYY-MM-DD`. */
export const dayIn = (timeZone: string | null, at: Date): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone ?? FALLBACK_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
};

/** The hour it is in `timeZone` at `at`, 0 to 23. */
export const hourIn = (timeZone: string | null, at: Date): number =>
  Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone ?? FALLBACK_TIME_ZONE,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(at),
  );

/** Today counts as due, not as late. Days compare as text. */
export const isDue = (dueDate: string | null, timeZone: string | null, at: Date): boolean =>
  dueDate !== null && dueDate <= dayIn(timeZone, at);

export const isOverdue = (dueDate: string | null, timeZone: string | null, at: Date): boolean =>
  dueDate !== null && dueDate < dayIn(timeZone, at);
