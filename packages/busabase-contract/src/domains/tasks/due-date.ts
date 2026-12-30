import { z } from "zod";

const isCalendarDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/** A day, not an instant: "Friday" is Friday wherever the reader is. */
export const DueDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31")
  .refine(isCalendarDate, "That day does not exist")
  .describe("The day it is due, `YYYY-MM-DD`.");

/** Same kind of day. Never on its own: the last day is the one that is waited for. */
export const StartDateSchema = DueDateSchema.describe(
  'The first day, `YYYY-MM-DD`, for something that takes several ("from the 1st to the 3rd"). Needs `dueDate`. The calendar shows it on all of them; the reminder still comes on the last.',
);

/** What falls on these days, counting everything that takes several. */
export const dayFilterShape = {
  from: DueDateSchema.optional().describe(
    "Only what is still going on this day or later, `YYYY-MM-DD`. With `to`: what falls on those days, both included.",
  ),
  to: DueDateSchema.optional().describe("Only what has begun by this day, `YYYY-MM-DD`."),
  undated: z
    .boolean()
    .optional()
    .describe("`true`: only what has no day yet. `false`: only what has one."),
};

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export const TimeZoneSchema = z
  .string()
  .max(64)
  .refine(isTimeZone, "Use an IANA time zone like Asia/Shanghai")
  .describe(
    "IANA time zone the day is meant in, for example `Asia/Shanghai`. Reminders arrive in the morning there. Give it whenever you give a due date.",
  );
