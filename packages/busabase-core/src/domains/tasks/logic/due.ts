/** Due days. A due date is a day in the task's own time zone, not an instant. */

import { ORPCError } from "@orpc/server";
import { gte, isNotNull, isNull, lte, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { type TaskDays, whyNotDays } from "../utils/task-days";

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

/** Morning where the due day is meant. Wide enough to survive a stopped scheduler. */
const MORNING = { from: 9, until: 12 } as const;

export const isMorning = (timeZone: string | null, at: Date): boolean => {
  const hour = hourIn(timeZone, at);
  return hour >= MORNING.from && hour < MORNING.until;
};

/** Today counts as due, not as late. Days compare as text. */
export const isDue = (dueDate: string | null, timeZone: string | null, at: Date): boolean =>
  dueDate !== null && dueDate <= dayIn(timeZone, at);

export const isOverdue = (dueDate: string | null, timeZone: string | null, at: Date): boolean =>
  dueDate !== null && dueDate < dayIn(timeZone, at);

export const assertDays = (days: TaskDays): void => {
  const message = whyNotDays(days);
  if (message) throw new ORPCError("BAD_REQUEST", { message });
};

/** What falls on the days asked for; something that takes several counts on each. */
export const onTheseDays = (
  { dueDate, startDate }: { dueDate: PgColumn; startDate: PgColumn },
  { from, to, undated }: { from?: string; to?: string; undated?: boolean },
): SQL[] => [
  ...(from ? [gte(dueDate, from)] : []),
  ...(to ? [lte(sql`coalesce(${startDate}, ${dueDate})`, to)] : []),
  ...(undated === undefined ? [] : [undated ? isNull(dueDate) : isNotNull(dueDate)]),
];
