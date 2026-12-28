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
